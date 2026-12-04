import { AddressReference } from "@akashnetwork/database/dbSchemas/base";
import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nextSignedTransactionAuditAt } from "@src/billing/lib/signed-transaction-audit-schedule/signed-transaction-audit-schedule";
import { SignedTransactionAuditCursorRepository } from "@src/billing/repositories/signed-transaction-audit-cursor/signed-transaction-audit-cursor.repository";
import { ExternalSignerHttpSdkService } from "@src/billing/services/external-signer-http-sdk/external-signer-http-sdk.service";
import { CHAIN_DB } from "@src/chain";
import { type ApiPgDatabase, JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import { AuditSignedTransactionsHandler } from "./audit-signed-transactions.handler";
import { AuditSignedTransactions } from "./audit-signed-transactions.job";

import { createAkashAddress, createAkashBlock, createTransaction } from "@test/seeders";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteCompletedJobs, deleteQueuedJobs, expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const AUDIT = AuditSignedTransactions[JOB_NAME];
const RUN_AT = "2099-06-01T00:10:00.000Z";

const jobWorkers = useJobWorkers(() => [container.resolve(AuditSignedTransactionsHandler)]);

describe(AuditSignedTransactionsHandler.name, () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    await deleteQueuedJobs(AUDIT);
    await deleteCompletedJobs(AUDIT);
    await db.execute(sql`delete from pgboss.job where name = ${AUDIT}`);
    await db.delete(resolveTable("SignedTransactionAuditCursors"));
    await container.resolve(CHAIN_DB).query('TRUNCATE "block" CASCADE');
  });

  it("asks the signer about the transactions of managed wallets only and moves past them, run the way a worker runs it", async () => {
    const { network, signer, cursorRepository, signTransactionAt, runAudit } = await setup();
    const { address: userWallet } = await seedUserWithWallet();
    await cursorRepository.saveHeight(network, 100);
    const byUserWallet = await signTransactionAt(101, userWallet);
    const byFundingWallet = await signTransactionAt(102, signer.fundingWallet);
    await signTransactionAt(103, createAkashAddress());

    await runAudit();

    expect(signer.askedAbout().map(hashes => [...hashes].sort())).toEqual([[byUserWallet.hash.toUpperCase(), byFundingWallet.hash.toUpperCase()].sort()]);
    await expect(cursorRepository.findHeight(network)).resolves.toBe(103);
  });

  it("queues the run after it at the next ten-minute mark when it runs, never to be retried", async () => {
    const { network, runAudit, findQueuedRuns } = await setup();
    const earliestNextRun = nextSignedTransactionAuditAt(new Date()).toISOString();

    await runAudit();

    const latestNextRun = nextSignedTransactionAuditAt(new Date()).toISOString();
    const [queued, ...others] = await findQueuedRuns();
    expect(others).toEqual([]);
    expect([earliestNextRun, latestNextRun]).toContain(queued.runAt);
    expect(queued).toEqual({ runAt: queued.runAt, singletonKey: `auditSignedTransactions.${network}.${queued.runAt}`, startsAt: queued.runAt, retryLimit: 0 });
  });

  it("queues one run for the next ten-minute mark however many replicas seed it", async () => {
    const { network, handler, findQueuedRuns } = await setup();

    await handler.seedNextRun(new Date("2099-06-01T00:00:00.000Z"));
    await handler.seedNextRun(new Date("2099-06-01T00:03:20.000Z"));
    await handler.seedNextRun(new Date("2099-06-01T00:09:59.999Z"));

    await expect(findQueuedRuns()).resolves.toEqual([
      { runAt: RUN_AT, singletonKey: `auditSignedTransactions.${network}.${RUN_AT}`, startsAt: RUN_AT, retryLimit: 0 }
    ]);
  });

  it("keeps the next run queued and its place on the chain when the signer cannot answer, without trying again itself", async () => {
    const { network, signer, cursorRepository, signTransactionAt, enqueueAudit, findQueuedRuns } = await setup();
    const { address: userWallet } = await seedUserWithWallet();
    await cursorRepository.saveHeight(network, 200);
    await signTransactionAt(201, userWallet);
    signer.failWith(new Error("The signer did not answer /v1/tx/unrecorded: database unavailable"));

    await enqueueAudit();

    const failed = await vi.waitFor(
      async () => {
        const [job] = await findJobRows(AUDIT, { data: { runAt: RUN_AT }, state: "failed" });
        if (!job) throw new Error("the audit has not failed yet");

        return job;
      },
      { timeout: 20_000, interval: 100 }
    );
    expect(failed).toMatchObject({ retry_count: 0, retry_limit: 0 });
    await expect(findQueuedRuns()).resolves.toHaveLength(1);
    await expect(cursorRepository.findHeight(network)).resolves.toBe(200);
  });

  it("lets the workers start when the next run cannot be queued", async () => {
    const { handler, findQueuedRuns } = await setup();
    vi.spyOn(container.resolve(JobQueueService), "enqueue").mockRejectedValue(new Error("queue unavailable"));

    await expect(handler.seedNextRun(new Date("2099-06-01T00:00:00.000Z"))).resolves.toBeUndefined();

    await expect(findQueuedRuns()).resolves.toEqual([]);
  });

  async function setup() {
    const network = container.resolve(CoreConfigService).get("NETWORK");
    const cursorRepository = container.resolve(SignedTransactionAuditCursorRepository);
    const externalSigner = container.resolve(ExternalSignerHttpSdkService);
    const askedAbout: string[][] = [];
    let failure: Error | undefined;
    const signer = {
      fundingWallet: createAkashAddress(),
      askedAbout: () => askedAbout,
      failWith: (error: Error) => {
        failure = error;
      }
    };
    vi.spyOn(externalSigner, "getFundingWalletAddresses").mockImplementation(async () => [signer.fundingWallet]);
    vi.spyOn(externalSigner, "findUnrecordedTransactions").mockImplementation(async hashes => {
      if (failure) throw failure;
      askedAbout.push([...hashes]);

      return [];
    });

    const { enqueue, startWorkers } = await jobWorkers();
    const handler = container.resolve(AuditSignedTransactionsHandler);

    const enqueueAudit = async () => {
      await enqueue(new AuditSignedTransactions({ runAt: RUN_AT }), { retryLimit: 0 });
      await startWorkers();
    };

    const runAudit = async () => {
      await enqueueAudit();
      await expectJobCompleted(AUDIT, { data: { runAt: RUN_AT } });
    };

    const signTransactionAt = async (height: number, signerAddress: string) => {
      await createAkashBlock({ height, isProcessed: true });
      const transaction = await createTransaction({ height });
      await AddressReference.create({ transactionId: transaction.id, address: signerAddress, type: "Signer", height });

      return transaction;
    };

    const findQueuedRuns = async () => {
      const queued = await findJobRows<{ runAt: string }>(AUDIT, { state: "created" });

      return queued.map(job => ({
        runAt: job.data.runAt,
        singletonKey: job.singleton_key,
        startsAt: new Date(job.start_after).toISOString(),
        retryLimit: job.retry_limit
      }));
    };

    return { network, handler, signer, cursorRepository, signTransactionAt, enqueueAudit, runAudit, findQueuedRuns };
  }
});
