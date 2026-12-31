import { asc, eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import {
  Accounts,
  DeploymentEvents,
  Deployments,
  IndexerState,
  LeaseMemoDeployments,
  Messages,
  MessageTypes,
  NetworkState,
  Transactions
} from "@src/db/schema";
import { FOLD_BATCH_BLOCKS, LeaseMemoDeploymentsJob } from "@src/jobs/lease-memo-deployments/lease-memo-deployments.job";
import { replayStream } from "@src/pipeline/modules";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import { LEASE_MEMO_DEPLOYMENTS_STREAM } from "@src/services/provider-lease-revenues/memo-lease-events";

const MEMO = "managed wallet tx";
const CREATE_LEASE_V1BETA4 = "/akash.market.v1beta4.MsgCreateLease";
const CREATE_LEASE_V1BETA5 = "/akash.market.v1beta5.MsgCreateLease";
const EXEC = "/cosmos.authz.v1beta1.MsgExec";

describe(LeaseMemoDeploymentsJob.name, () => {
  it("folds each deployment leased through a create-lease transaction with a memo, under the last height it was, up to the last aggregated block", async () => {
    const { job, readFolded, readFoldedHeight, logger } = await setup({
      aggregatedHeight: 30,
      leases: [
        { dseq: "1", height: 10, memo: MEMO },
        { dseq: "1", height: 20, memo: MEMO, type: CREATE_LEASE_V1BETA4 },
        { dseq: "2", height: 12, memo: "akash console" },
        { dseq: "3", height: 31, memo: MEMO }
      ]
    });

    await job.run(new AbortController().signal);

    expect(await readFolded()).toEqual([
      { memo: "akash console", dseq: "2", lastLeaseHeight: 12 },
      { memo: MEMO, dseq: "1", lastLeaseHeight: 20 }
    ]);
    expect(await readFoldedHeight()).toBe(30);
    expect(logger.info).toHaveBeenCalledWith({ event: "LEASE_MEMO_DEPLOYMENTS_FOLDED", fromHeight: 0, toHeight: 30, rows: 2 });
  });

  it("leaves out a lease created through another message, without a memo, or with a memo too long for the memo index", async () => {
    const { job, readFolded } = await setup({
      aggregatedHeight: 30,
      leases: [
        { dseq: "1", height: 10, memo: MEMO, type: EXEC },
        { dseq: "2", height: 11, memo: "" },
        { dseq: "3", height: 12, memo: null },
        { dseq: "4", height: 13, memo: "m".repeat(257) },
        { dseq: "5", height: 14, memo: "m".repeat(256) }
      ]
    });

    await job.run(new AbortController().signal);

    expect(await readFolded()).toEqual([{ memo: "m".repeat(256), dseq: "5", lastLeaseHeight: 14 }]);
  });

  it("carries on from the height it reached and moves a deployment leased again to its later height", async () => {
    const { job, readFolded, readFoldedHeight, aggregateUpTo, logger } = await setup({
      aggregatedHeight: 15,
      leases: [
        { dseq: "1", height: 10, memo: MEMO },
        { dseq: "1", height: 20, memo: MEMO }
      ]
    });
    await job.run(new AbortController().signal);

    await aggregateUpTo(25);
    await job.run(new AbortController().signal);

    expect(await readFolded()).toEqual([{ memo: MEMO, dseq: "1", lastLeaseHeight: 20 }]);
    expect(await readFoldedHeight()).toBe(25);
    expect(logger.info).toHaveBeenLastCalledWith({ event: "LEASE_MEMO_DEPLOYMENTS_FOLDED", fromHeight: 15, toHeight: 25, rows: 1 });
  });

  it("folds a range longer than one batch in several commits", async () => {
    const { job, readFolded, readFoldedHeight, logger } = await setup({
      aggregatedHeight: 2 * FOLD_BATCH_BLOCKS + 5,
      leases: [
        { dseq: "1", height: FOLD_BATCH_BLOCKS, memo: MEMO },
        { dseq: "2", height: FOLD_BATCH_BLOCKS + 1, memo: MEMO },
        { dseq: "3", height: 2 * FOLD_BATCH_BLOCKS + 5, memo: MEMO }
      ]
    });

    await job.run(new AbortController().signal);

    expect((await readFolded()).map(row => row.dseq)).toEqual(["1", "2", "3"]);
    expect(await readFoldedHeight()).toBe(2 * FOLD_BATCH_BLOCKS + 5);
    expect(logger.info).toHaveBeenCalledWith({ event: "LEASE_MEMO_DEPLOYMENTS_FOLDED", fromHeight: 0, toHeight: 2 * FOLD_BATCH_BLOCKS + 5, rows: 3 });
  });

  it("stops before the next batch once its run is aborted, keeping what it folded", async () => {
    const { job, readFolded, readFoldedHeight } = await setup({ aggregatedHeight: 30, leases: [{ dseq: "1", height: 10, memo: MEMO }] });
    const controller = new AbortController();
    controller.abort(new Error("job timed out"));

    await expect(job.run(controller.signal)).rejects.toThrow("job timed out");

    expect(await readFolded()).toEqual([]);
    expect(await readFoldedHeight()).toBeUndefined();
  });

  it("folds nothing before the first block is aggregated", async () => {
    const { job, readFolded, readFoldedHeight, logger } = await setup({ aggregatedHeight: null, leases: [{ dseq: "1", height: 10, memo: MEMO }] });

    await job.run(new AbortController().signal);

    expect(await readFolded()).toEqual([]);
    expect(await readFoldedHeight()).toBeUndefined();
    expect(logger.info).toHaveBeenCalledWith({ event: "LEASE_MEMO_DEPLOYMENTS_FOLDED", fromHeight: 0, toHeight: 0, rows: 0 });
  });

  it("folds nothing and claims no height while an akash replay owns the table", async () => {
    const { job, db, readFolded, readFoldedHeight, logger } = await setup({ aggregatedHeight: 30, leases: [{ dseq: "1", height: 10, memo: MEMO }] });
    await db.insert(IndexerState).values({ stream: replayStream("akash"), lastHeight: 5, updatedAt: new Date() });

    await job.run(new AbortController().signal);

    expect(await readFolded()).toEqual([]);
    expect(await readFoldedHeight()).toBeUndefined();
    expect(logger.info).toHaveBeenCalledWith({ event: "LEASE_MEMO_DEPLOYMENTS_RESET_DURING_RUN", fromHeight: 0, stoppedAtHeight: 0, rows: 0 });
  });

  it("stops without resurrecting its checkpoint when an akash reset lands between two batches", async () => {
    const { job, db, readFolded, readFoldedHeight, logger } = await setup({
      aggregatedHeight: 2 * FOLD_BATCH_BLOCKS,
      leases: [
        { dseq: "1", height: 10, memo: MEMO },
        { dseq: "2", height: FOLD_BATCH_BLOCKS + 10, memo: MEMO }
      ]
    });
    const transaction = db.transaction.bind(db);
    const resetAfterFirstBatch = vi.spyOn(db, "transaction").mockImplementationOnce(async (...args: Parameters<typeof db.transaction>) => {
      const result = await transaction(...args);
      await db.delete(LeaseMemoDeployments);
      await db.delete(IndexerState).where(eq(IndexerState.stream, LEASE_MEMO_DEPLOYMENTS_STREAM));
      return result;
    });

    await job.run(new AbortController().signal);
    resetAfterFirstBatch.mockRestore();

    expect(await readFolded()).toEqual([]);
    expect(await readFoldedHeight()).toBeUndefined();
    expect(logger.info).toHaveBeenCalledWith({
      event: "LEASE_MEMO_DEPLOYMENTS_RESET_DURING_RUN",
      fromHeight: 0,
      stoppedAtHeight: FOLD_BATCH_BLOCKS,
      rows: 1
    });
  });

  async function setup(input: { aggregatedHeight: number | null; leases: { dseq: string; height: number; memo: string | null; type?: string }[] }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(LeaseMemoDeployments);
    await db.delete(IndexerState);
    await db.delete(NetworkState);
    await db.delete(DeploymentEvents);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Deployments);
    await db.delete(Accounts);

    const [owner] = await db.insert(Accounts).values({ address: "akash1owner" }).returning();
    const messageTypes = await db
      .insert(MessageTypes)
      .values([CREATE_LEASE_V1BETA4, CREATE_LEASE_V1BETA5, EXEC].map(type => ({ type })))
      .returning();
    const typeIdOf = (type: string) => messageTypes.find(messageType => messageType.type === type)!.id;
    const dseqs = [...new Set(input.leases.map(lease => lease.dseq))];
    const deployments = dseqs.length
      ? await db
          .insert(Deployments)
          .values(dseqs.map(dseq => buildDeployment(owner.id, dseq)))
          .returning()
      : [];
    const deploymentIdOf = (dseq: string) => deployments.find(deployment => deployment.dseq === dseq)!.id;

    for (const [txIndex, lease] of input.leases.entries()) {
      await db
        .insert(Transactions)
        .values({ height: lease.height, index: txIndex, hash: Buffer.from([txIndex]), code: 0, gasUsed: 1, gasWanted: 1, fee: [], memo: lease.memo });
      await db.insert(Messages).values({ height: lease.height, txIndex, index: 0, typeId: typeIdOf(lease.type ?? CREATE_LEASE_V1BETA5), body: null });
      await db
        .insert(DeploymentEvents)
        .values({ deploymentId: deploymentIdOf(lease.dseq), height: lease.height, ordinal: txIndex, txIndex, msgIndex: 0, type: "lease_created" });
    }

    const aggregateUpTo = async (height: number) => {
      await db
        .insert(NetworkState)
        .values({ id: 1, lastAggregatedHeight: height, lastAggregatedAt: new Date("2026-08-11T00:00:00Z") })
        .onConflictDoUpdate({ target: NetworkState.id, set: { lastAggregatedHeight: height } });
    };
    if (input.aggregatedHeight !== null) await aggregateUpTo(input.aggregatedHeight);

    const logger = mock<LoggerService>();

    return {
      job: new LeaseMemoDeploymentsJob(db, logger),
      db,
      logger,
      aggregateUpTo,
      readFolded: async () =>
        await db
          .select({ memo: LeaseMemoDeployments.memo, dseq: Deployments.dseq, lastLeaseHeight: LeaseMemoDeployments.lastLeaseHeight })
          .from(LeaseMemoDeployments)
          .innerJoin(Deployments, eq(Deployments.id, LeaseMemoDeployments.deploymentId))
          .orderBy(asc(LeaseMemoDeployments.memo), asc(Deployments.dseq)),
      readFoldedHeight: async () => {
        const [state] = await db.select().from(IndexerState).where(eq(IndexerState.stream, LEASE_MEMO_DEPLOYMENTS_STREAM));
        return state?.lastHeight;
      }
    };
  }

  function buildDeployment(ownerAccountId: number, dseq: string) {
    return {
      ownerAccountId,
      dseq,
      denom: "uact",
      deposit: "0",
      balance: "0",
      withdrawnAmount: "0",
      lastProcessedHeight: 10,
      createdHeight: 10,
      createdAt: new Date("2026-08-11T00:01:00Z"),
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
  }
});
