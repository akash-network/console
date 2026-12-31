import { createHash } from "crypto";
import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import {
  Accounts,
  Bids,
  Blocks,
  DeploymentEvents,
  DeploymentGroupResources,
  DeploymentGroups,
  Deployments,
  IndexerState,
  LeaseMemoDeployments,
  Leases,
  Messages,
  MessageTypes,
  NetworkState,
  ProviderAuditSignatures,
  Providers,
  Transactions
} from "@src/db/schema";
import { LeaseMemoDeploymentsJob } from "@src/jobs/lease-memo-deployments/lease-memo-deployments.job";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import { ProviderLeaseRevenuesService } from "@src/services/provider-lease-revenues/provider-lease-revenues.service";

import { recordTransactionStatementTimeouts } from "@test/services/transaction-statement-timeout";

const MEMO = "managed wallet tx";
const CREATE_LEASE = "/akash.market.v1beta5.MsgCreateLease";
const EXEC = "/cosmos.authz.v1beta1.MsgExec";

describe(ProviderLeaseRevenuesService.name, () => {
  it("sums each provider's dollar-priced leases of the deployments leased with the memo, highest first", async () => {
    const { service } = await setup();

    expect(await service.list({ memo: MEMO, afterHeight: 10 })).toEqual([
      { hostUri: "https://b.example", usdEarned: "5.00" },
      { hostUri: "https://a.example", usdEarned: "1.50" }
    ]);
  });

  it("counts a deployment leased in the block right after the given one, and not one leased in it", async () => {
    const { service } = await setup();

    const fromEarlier = await service.list({ memo: MEMO, afterHeight: 9 });

    expect(fromEarlier).toEqual([
      { hostUri: "https://b.example", usdEarned: "5.00" },
      { hostUri: "https://a.example", usdEarned: "4.50" }
    ]);
  });

  it("stores a transaction whose memo is too long for an index entry, and still finds the leases taken with the memo asked for", async () => {
    const { service, db } = await setup();
    const memoPastTheIndexEntryLimit = Array.from({ length: 150 }, (_, part) => createHash("sha256").update(String(part)).digest("base64")).join("");

    await db
      .insert(Transactions)
      .values({ height: 12, index: 900, hash: Buffer.from("120900", "hex"), code: 0, gasUsed: 1, gasWanted: 1, fee: [], memo: memoPastTheIndexEntryLimit });

    expect(memoPastTheIndexEntryLimit.length).toBeGreaterThan(6000);
    expect(await service.list({ memo: MEMO, afterHeight: 10 })).toEqual([
      { hostUri: "https://b.example", usdEarned: "5.00" },
      { hostUri: "https://a.example", usdEarned: "1.50" }
    ]);
  });

  it("returns an empty list for a memo no lease was taken with", async () => {
    const { service } = await setup();

    expect(await service.list({ memo: "no such memo", afterHeight: 0 })).toEqual([]);
  });

  it("counts the leases taken since the last fold through the memo index", async () => {
    const { service, foldUpTo } = await setup();

    await foldUpTo(15);

    expect(await service.list({ memo: MEMO, afterHeight: 10 })).toEqual([
      { hostUri: "https://b.example", usdEarned: "5.00" },
      { hostUri: "https://a.example", usdEarned: "1.50" }
    ]);
  });

  it.each([0, 11, 12, 15, 20, 40])("answers what the memo scan it replaces answers, with the deployments folded up to height %i", async foldedHeight => {
    const { service, foldUpTo, listByMemoScan } = await setup();
    await foldUpTo(foldedHeight);

    for (const memo of [MEMO, "akash console", "no such memo"]) {
      for (const afterHeight of [0, 9, 10, 11, 12, 14, 15, 19, 20, 40]) {
        expect(await service.list({ memo, afterHeight })).toEqual(await listByMemoScan({ memo, afterHeight }));
      }
    }
    expect(await listByMemoScan({ memo: MEMO, afterHeight: 9 })).toHaveLength(2);
  });

  it("runs under the slow-route statement timeout and hands the connection back with the session default", async () => {
    const { service, db } = await setup();
    const [sessionDefault] = await db.execute<{ statement_timeout: string }>(sql`SHOW statement_timeout`);
    const recorded = recordTransactionStatementTimeouts(db);

    await service.list({ memo: "nothing", afterHeight: 0 });
    recorded.restore();

    expect(recorded.timeouts).toEqual(["29s"]);
    const [session] = await db.execute<{ statement_timeout: string }>(sql`SHOW statement_timeout`);
    expect(session.statement_timeout).toBe(sessionDefault.statement_timeout);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(LeaseMemoDeployments);
    await db.delete(IndexerState);
    await db.delete(NetworkState);
    await db.delete(DeploymentEvents);
    await db.delete(Leases);
    await db.delete(Bids);
    await db.delete(DeploymentGroupResources);
    await db.delete(DeploymentGroups);
    await db.delete(ProviderAuditSignatures);
    await db.delete(Providers);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);
    await db.delete(Deployments);
    await db.delete(Accounts);

    const [owner, providerA, providerB] = await db
      .insert(Accounts)
      .values([{ address: "akash1owner" }, { address: "akash1providera" }, { address: "akash1providerb" }])
      .returning();
    await db.insert(Providers).values([
      { ownerAccountId: providerA.id, hostUri: "https://a.example", attributes: [], lastProcessedHeight: 1, createdHeight: 1 },
      { ownerAccountId: providerB.id, hostUri: "https://b.example", attributes: [], lastProcessedHeight: 1, createdHeight: 1 }
    ]);
    await db.insert(Blocks).values(
      [10, 12, 15, 20, 40].map(height => ({
        height,
        datetime: new Date(Date.parse("2026-08-11T00:00:00Z") + height * 6000),
        hash: Buffer.from(`aa${height}`, "hex"),
        parentHash: null,
        proposerAddress: "PROPOSER",
        txCount: 1
      }))
    );
    const [createLease, exec] = await db
      .insert(MessageTypes)
      .values([{ type: CREATE_LEASE }, { type: EXEC }])
      .returning();

    const leases = [
      {
        dseq: "1",
        height: 12,
        txIndex: 0,
        memo: MEMO,
        typeId: createLease.id,
        provider: providerA,
        closedHeight: 22,
        predicted: "100",
        price: "100000",
        denom: "uact"
      },
      {
        dseq: "1",
        height: 15,
        txIndex: 0,
        memo: "akash console",
        typeId: createLease.id,
        provider: providerB,
        closedHeight: null,
        predicted: "100",
        price: "200000",
        denom: "uact",
        oseq: 2
      },
      {
        dseq: "1",
        height: 15,
        txIndex: 1,
        memo: MEMO,
        typeId: createLease.id,
        provider: providerA,
        closedHeight: 25,
        predicted: "100",
        price: "900000",
        denom: "uakt",
        oseq: 3
      },
      {
        dseq: "2",
        height: 12,
        txIndex: 1,
        memo: "akash console",
        typeId: createLease.id,
        provider: providerA,
        closedHeight: 22,
        predicted: "100",
        price: "700000",
        denom: "uact"
      },
      {
        dseq: "3",
        height: 10,
        txIndex: 0,
        memo: MEMO,
        typeId: createLease.id,
        provider: providerA,
        closedHeight: 40,
        predicted: "100",
        price: "100000",
        denom: "uusdc"
      },
      {
        dseq: "4",
        height: 20,
        txIndex: 0,
        memo: MEMO,
        typeId: createLease.id,
        provider: providerA,
        closedHeight: null,
        predicted: "30",
        price: "50000",
        denom: "uusdc"
      },
      {
        dseq: "5",
        height: 20,
        txIndex: 1,
        memo: MEMO,
        typeId: exec.id,
        provider: providerA,
        closedHeight: 22,
        predicted: "100",
        price: "800000",
        denom: "uact"
      }
    ];
    const deployments = await db
      .insert(Deployments)
      .values(["1", "2", "3", "4", "5"].map(dseq => buildDeployment(owner.id, dseq)))
      .returning();
    const groups = await db
      .insert(DeploymentGroups)
      .values(deployments.map(deployment => ({ deploymentId: deployment.id, gseq: 1 })))
      .returning();
    const deploymentOf = (dseq: string) => deployments.find(deployment => deployment.dseq === dseq)!;
    const groupOf = (dseq: string) => groups.find(group => group.deploymentId === deploymentOf(dseq).id)!;

    await db.insert(Transactions).values(
      leases.map(({ height, txIndex, memo }) => ({
        height,
        index: txIndex,
        hash: Buffer.from(`${height}0${txIndex}`, "hex"),
        code: 0,
        gasUsed: 1,
        gasWanted: 1,
        fee: [],
        memo
      }))
    );
    await db.insert(Messages).values(leases.map(({ height, txIndex, typeId }) => ({ height, txIndex, index: 0, typeId, body: null })));
    await db.insert(DeploymentEvents).values(
      leases.map(({ dseq, height, txIndex }) => ({
        deploymentId: deploymentOf(dseq).id,
        height,
        ordinal: txIndex,
        txIndex,
        msgIndex: 0,
        type: "lease_created" as const
      }))
    );
    await db.insert(Leases).values(
      leases.map(({ dseq, height, provider, closedHeight, predicted, price, denom, oseq }) => ({
        deploymentId: deploymentOf(dseq).id,
        deploymentGroupId: groupOf(dseq).id,
        gseq: 1,
        oseq: oseq ?? 1,
        providerAccountId: provider.id,
        price,
        denom,
        predictedClosedHeight: predicted,
        createdHeight: height,
        createdAt: new Date("2026-08-11T00:01:00Z"),
        closedHeight,
        cpuUnits: 0,
        gpuUnits: 0,
        memoryBytes: 0,
        ephemeralStorageBytes: 0,
        persistentStorageBytes: 0
      }))
    );

    const foldUpTo = async (height: number) => {
      await db.insert(NetworkState).values({ id: 1, lastAggregatedHeight: height, lastAggregatedAt: new Date("2026-08-11T00:00:00Z") });
      await new LeaseMemoDeploymentsJob(db, mock<LoggerService>()).run(new AbortController().signal);
    };

    return {
      service: container.resolve(ProviderLeaseRevenuesService),
      db,
      foldUpTo,
      listByMemoScan: (query: { memo: string; afterHeight: number }) => listByMemoScan(db, query)
    };
  }

  async function listByMemoScan(db: ChainDatabase, { memo, afterHeight }: { memo: string; afterHeight: number }) {
    const rows = await db.execute<{ host_uri: string; usd_earned: string }>(sql`
      WITH memo_deployments AS (
        SELECT DISTINCT ${DeploymentEvents.deploymentId} AS deployment_id
        FROM ${DeploymentEvents}
        INNER JOIN ${Transactions} ON ${Transactions.height} = ${DeploymentEvents.height} AND ${Transactions.index} = ${DeploymentEvents.txIndex}
        INNER JOIN ${Messages}
          ON ${Messages.height} = ${DeploymentEvents.height} AND ${Messages.txIndex} = ${DeploymentEvents.txIndex} AND ${Messages.index} = ${DeploymentEvents.msgIndex}
        INNER JOIN ${MessageTypes} ON ${MessageTypes.id} = ${Messages.typeId}
          AND ${MessageTypes.type} IN ('/akash.market.v1beta4.MsgCreateLease', '/akash.market.v1beta5.MsgCreateLease')
        WHERE ${DeploymentEvents.type} = 'lease_created' AND ${DeploymentEvents.height} > ${afterHeight} AND ${Transactions.memo} = ${memo}
          AND length(${Transactions.memo}) <= 256
      ),
      billed_leases AS (
        SELECT ${Leases.providerAccountId} AS provider_account_id,
               round(
                 (LEAST((SELECT max(${Blocks.height}) FROM ${Blocks}), COALESCE(${Leases.closedHeight}, ${Leases.predictedClosedHeight})) - ${Leases.createdHeight})
                   * ${Leases.price} / 1000000,
                 2
               ) AS usd_spent
        FROM memo_deployments
        INNER JOIN ${Leases} ON ${Leases.deploymentId} = memo_deployments.deployment_id
        WHERE ${Leases.denom} IN ('uusdc', 'uact')
      )
      SELECT ${Providers.hostUri} AS host_uri, sum(billed_leases.usd_spent)::text AS usd_earned
      FROM billed_leases
      INNER JOIN ${Providers} ON ${Providers.ownerAccountId} = billed_leases.provider_account_id
      GROUP BY ${Providers.hostUri}
      ORDER BY sum(billed_leases.usd_spent) DESC, ${Providers.hostUri}
    `);

    return rows.map(row => ({ hostUri: row.host_uri, usdEarned: row.usd_earned }));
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
