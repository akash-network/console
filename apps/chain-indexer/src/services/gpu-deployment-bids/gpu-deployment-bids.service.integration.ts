import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import {
  Accounts,
  Bids,
  Blocks,
  DeploymentEvents,
  DeploymentGroupResources,
  DeploymentGroups,
  Deployments,
  Leases,
  Messages,
  MessageTypes,
  Transactions
} from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { GpuDeploymentBidsService } from "@src/services/gpu-deployment-bids/gpu-deployment-bids.service";

import { recordTransactionStatementTimeouts } from "@test/services/transaction-statement-timeout";

const OWNER = "akash1owner";
const BID = "/akash.market.v1beta5.MsgCreateBid";
const LEGACY_BID = "/akash.market.v1beta4.MsgCreateBid";
const CLOSE_BID = "/akash.market.v1beta5.MsgCloseBid";

describe(GpuDeploymentBidsService.name, () => {
  it("lists the single-gpu deployments created from the block on, oldest first, each with its bids in chain order", async () => {
    const { service } = await setup();

    const page = await service.list({ minHeight: 10, limit: 100 });

    expect(page.nextCursor).toBeNull();
    expect(page.deployments).toEqual([
      {
        owner: OWNER,
        dseq: "101",
        createdHeight: 10,
        bids: [
          { height: 11, datetime: "2026-08-11T00:01:06.000Z", txHash: "1100", type: BID, data: { price: { denom: "uact", amount: "1" } } },
          { height: 11, datetime: "2026-08-11T00:01:06.000Z", txHash: "1101", type: LEGACY_BID, data: { provider: "akash1legacy" } },
          { height: 12, datetime: "2026-08-11T00:01:12.000Z", txHash: "1200", type: BID, data: { price: { denom: "uact", amount: "2" } } }
        ]
      },
      { owner: OWNER, dseq: "104", createdHeight: 10, bids: [] },
      { owner: OWNER, dseq: "105", createdHeight: 12, bids: [{ height: 13, datetime: "2026-08-11T00:01:18.000Z", txHash: "1300", type: BID, data: null }] }
    ]);
  });

  it("leaves out deployments without a single-gpu resource and those created before the block", async () => {
    const { service } = await setup();

    const { deployments } = await service.list({ minHeight: 10, limit: 100 });

    expect(deployments.map(deployment => deployment.dseq)).not.toContain("100");
    expect(deployments.map(deployment => deployment.dseq)).not.toContain("102");
    expect(deployments.map(deployment => deployment.dseq)).not.toContain("103");
  });

  it("leaves out a bid placed before the block and an event that is not a bid message", async () => {
    const { service } = await setup();

    const { deployments } = await service.list({ minHeight: 12, limit: 100 });

    expect(deployments).toEqual([expect.objectContaining({ dseq: "105", bids: [expect.objectContaining({ txHash: "1300" })] })]);
    expect((await service.list({ minHeight: 10, limit: 100 })).deployments[0].bids.map(bid => bid.type)).not.toContain(CLOSE_BID);
  });

  it("pages through the deployments with the cursor of the page before, and ends on a null cursor", async () => {
    const { service } = await setup();
    const everything = await service.list({ minHeight: 10, limit: 100 });

    const firstPage = await service.list({ minHeight: 10, limit: 2 });
    const lastPage = await service.list({ minHeight: 10, limit: 2, after: firstPage.nextCursor ?? undefined });

    expect(firstPage.deployments.map(deployment => deployment.dseq)).toEqual(["101", "104"]);
    expect(firstPage.nextCursor).toEqual(expect.stringMatching(/^10-\d+$/));
    expect(lastPage.nextCursor).toBeNull();
    expect([...firstPage.deployments, ...lastPage.deployments]).toEqual(everything.deployments);
  });

  it("ends a page that holds exactly the deployments left on a null cursor", async () => {
    const { service } = await setup();

    const page = await service.list({ minHeight: 10, limit: 3 });

    expect(page.deployments).toHaveLength(3);
    expect(page.nextCursor).toBeNull();
  });

  it("returns an empty page when no single-gpu deployment was created from the block on", async () => {
    const { service } = await setup();

    expect(await service.list({ minHeight: 13, limit: 100 })).toEqual({ deployments: [], nextCursor: null });
  });

  it("runs under the slow-route statement timeout and hands the connection back with the session default", async () => {
    const { service, db } = await setup();
    const [sessionDefault] = await db.execute<{ statement_timeout: string }>(sql`SHOW statement_timeout`);
    const recorded = recordTransactionStatementTimeouts(db);

    await service.list({ minHeight: 0, limit: 10 });
    recorded.restore();

    expect(recorded.timeouts).toEqual(["29s"]);
    const [session] = await db.execute<{ statement_timeout: string }>(sql`SHOW statement_timeout`);
    expect(session.statement_timeout).toBe(sessionDefault.statement_timeout);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(DeploymentEvents);
    await db.delete(Leases);
    await db.delete(Bids);
    await db.delete(DeploymentGroupResources);
    await db.delete(DeploymentGroups);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);
    await db.delete(Deployments);
    await db.delete(Accounts);

    const [owner] = await db.insert(Accounts).values({ address: OWNER }).returning();
    const deployments = await db
      .insert(Deployments)
      .values([
        buildDeployment(owner.id, "100", 9),
        buildDeployment(owner.id, "101", 10),
        buildDeployment(owner.id, "102", 10),
        buildDeployment(owner.id, "103", 11),
        buildDeployment(owner.id, "104", 10),
        buildDeployment(owner.id, "105", 12)
      ])
      .returning();
    const deploymentOf = (dseq: string) => deployments.find(deployment => deployment.dseq === dseq)!;
    const groups = await db
      .insert(DeploymentGroups)
      .values(deployments.map(deployment => ({ deploymentId: deployment.id, gseq: 1 })))
      .returning();
    const groupOf = (dseq: string) => groups.find(group => group.deploymentId === deploymentOf(dseq).id)!;
    await db
      .insert(DeploymentGroupResources)
      .values([
        buildResource(groupOf("100").id, 0, 1),
        buildResource(groupOf("101").id, 0, 0),
        buildResource(groupOf("101").id, 1, 1),
        buildResource(groupOf("102").id, 0, 2),
        buildResource(groupOf("103").id, 0, 0),
        buildResource(groupOf("104").id, 0, 1),
        buildResource(groupOf("105").id, 0, 1)
      ]);

    await db.insert(Blocks).values(
      [9, 10, 11, 12, 13].map(height => ({
        height,
        datetime: new Date(Date.parse("2026-08-11T00:00:00Z") + height * 6000),
        hash: Buffer.from(`aa${height}`.padEnd(6, "0"), "hex"),
        parentHash: null,
        proposerAddress: "PROPOSER",
        txCount: 1
      }))
    );
    const [bid, legacyBid, closeBid] = await db
      .insert(MessageTypes)
      .values([{ type: BID }, { type: LEGACY_BID }, { type: CLOSE_BID }])
      .returning();
    const messages = [
      { height: 9, txIndex: 0, index: 0, typeId: bid.id, body: { price: { denom: "uact", amount: "9" } }, dseq: "100" },
      { height: 11, txIndex: 0, index: 0, typeId: bid.id, body: { price: { denom: "uact", amount: "1" } }, dseq: "101" },
      { height: 11, txIndex: 1, index: 0, typeId: legacyBid.id, body: { provider: "akash1legacy" }, dseq: "101" },
      { height: 11, txIndex: 2, index: 0, typeId: bid.id, body: { price: { denom: "uact", amount: "5" } }, dseq: "102" },
      { height: 12, txIndex: 0, index: 0, typeId: bid.id, body: { price: { denom: "uact", amount: "2" } }, dseq: "101" },
      { height: 12, txIndex: 1, index: 0, typeId: closeBid.id, body: {}, dseq: "101" },
      { height: 13, txIndex: 0, index: 0, typeId: bid.id, body: null, dseq: "105" }
    ];
    await db.insert(Transactions).values(
      messages.map(({ height, txIndex }) => ({
        height,
        index: txIndex,
        hash: Buffer.from(`${height}0${txIndex}`, "hex"),
        code: 0,
        gasUsed: 1,
        gasWanted: 1,
        fee: []
      }))
    );
    await db.insert(Messages).values(messages.map(({ height, txIndex, index, typeId, body }) => ({ height, txIndex, index, typeId, body })));
    await db.insert(DeploymentEvents).values(
      messages.map(({ height, txIndex, index, dseq }) => ({
        deploymentId: deploymentOf(dseq).id,
        height,
        ordinal: txIndex,
        txIndex,
        msgIndex: index,
        type: "bid_created" as const
      }))
    );

    return { service: container.resolve(GpuDeploymentBidsService), db };
  }

  function buildDeployment(ownerAccountId: number, dseq: string, createdHeight: number) {
    return {
      ownerAccountId,
      dseq,
      denom: "uact",
      deposit: "0",
      balance: "0",
      withdrawnAmount: "0",
      lastProcessedHeight: createdHeight,
      createdHeight,
      createdAt: new Date("2026-08-11T00:01:00Z"),
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
  }

  function buildResource(deploymentGroupId: number, idx: number, gpuUnits: number) {
    return {
      deploymentGroupId,
      idx,
      count: 1,
      cpuUnits: 100,
      gpuUnits,
      memoryBytes: 1,
      ephemeralStorageBytes: 1,
      persistentStorageBytes: 0,
      price: "1",
      priceDenom: "uact"
    };
  }
});
