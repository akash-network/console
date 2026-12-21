import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Bids, Blocks, DailyPrices, DeploymentGroups, Deployments, Leases } from "@src/db/schema";
import { ListDeploymentBidsQuerySchema } from "@src/http-schemas/deployment-bids.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { DeploymentBidsService } from "@src/services/deployment-bids/deployment-bids.service";

describe(DeploymentBidsService.name, () => {
  it("lists every bid on the deployment's orders with its outcome, provider, block times and dollar price", async () => {
    const { service } = await setup();

    const page = await service.list("akash1owner", "100", { limit: 10 });

    expect(page).toEqual({
      nextCursor: null,
      bids: [
        {
          gseq: 1,
          oseq: 1,
          bseq: 0,
          provider: "akash1winner",
          state: "active",
          outcome: "won",
          price: { denom: "uakt", amount: "2.000000000000000000" },
          microUsdPerBlock: 5,
          createdHeight: 10,
          createdAt: "2026-12-01T00:01:00.000Z",
          closedHeight: null,
          closedAt: null,
          closedBySettlement: false
        },
        {
          gseq: 1,
          oseq: 1,
          bseq: 0,
          provider: "akash1loser",
          state: "closed",
          outcome: "lost",
          price: { denom: "uakt", amount: "3.000000000000000000" },
          microUsdPerBlock: 7.5,
          createdHeight: 10,
          createdAt: "2026-12-01T00:01:00.000Z",
          closedHeight: 20,
          closedAt: "2026-12-02T00:02:00.000Z",
          closedBySettlement: false
        },
        {
          gseq: 1,
          oseq: 2,
          bseq: 0,
          provider: "akash1winner",
          state: "closed",
          outcome: "won",
          price: { denom: "uact", amount: "1.250000000000000000" },
          microUsdPerBlock: 1.25,
          createdHeight: 20,
          createdAt: "2026-12-02T00:02:00.000Z",
          closedHeight: 30,
          closedAt: null,
          closedBySettlement: true
        },
        expect.objectContaining({ oseq: 2, provider: "akash1loser", state: "open", outcome: "open", microUsdPerBlock: null }),
        expect.objectContaining({ oseq: 3, provider: "akash1winner", outcome: "open", microUsdPerBlock: null })
      ]
    });
  });

  it("pages through the bids in key order", async () => {
    const { service } = await setup();

    const first = await service.list("akash1owner", "100", { limit: 2 });
    const second = await service.list("akash1owner", "100", { limit: 2, after: first!.nextCursor! });
    const third = await service.list("akash1owner", "100", { limit: 2, after: second!.nextCursor! });

    expect(first!.bids.map(bid => [bid.oseq, bid.provider])).toEqual([
      [1, "akash1winner"],
      [1, "akash1loser"]
    ]);
    expect(second!.bids.map(bid => [bid.oseq, bid.provider])).toEqual([
      [2, "akash1winner"],
      [2, "akash1loser"]
    ]);
    expect(third).toEqual({ bids: [expect.objectContaining({ oseq: 3 })], nextCursor: null });
  });

  it("pages on from a cursor that holds the largest provider account id", async () => {
    const { service, db, deploymentId } = await setup();
    const [largest] = await db.insert(Accounts).values({ id: 2_147_483_647, address: "akash1largest" }).returning();
    await db.insert(Bids).values({ deploymentId, gseq: 1, oseq: 3, bseq: 0, providerAccountId: largest.id, price: "1", denom: "uakt", state: "open", createdHeight: 20 });
    await db.insert(Bids).values({ deploymentId, gseq: 1, oseq: 4, bseq: 0, providerAccountId: largest.id, price: "1", denom: "uakt", state: "open", createdHeight: 20 });

    const first = await service.list("akash1owner", "100", { limit: 6 });
    const { after } = ListDeploymentBidsQuerySchema.parse({ after: first!.nextCursor });
    const second = await service.list("akash1owner", "100", { limit: 6, after });

    expect(first!.nextCursor).toBe("1-3-0-2147483647");
    expect(second).toEqual({ bids: [expect.objectContaining({ oseq: 4, provider: "akash1largest" })], nextCursor: null });
  });

  it("returns null for a deployment that is not indexed and no bids for one nobody bid on", async () => {
    const { service } = await setup();

    expect(await service.list("akash1owner", "999", { limit: 10 })).toBeNull();
    expect(await service.list("akash1stranger", "100", { limit: 10 })).toBeNull();
    expect(await service.list("akash1owner", "200", { limit: 10 })).toEqual({ bids: [], nextCursor: null });
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Leases);
    await db.delete(Bids);
    await db.delete(DeploymentGroups);
    await db.delete(Deployments);
    await db.delete(Accounts);
    await db.delete(Blocks);
    await db.delete(DailyPrices);

    const [owner, winner, loser] = await db
      .insert(Accounts)
      .values([{ address: "akash1owner" }, { address: "akash1winner" }, { address: "akash1loser" }])
      .returning();
    await db.insert(Blocks).values([
      { height: 10, datetime: new Date("2026-12-01T00:01:00Z"), hash: Buffer.from("10", "hex"), proposerAddress: "P", txCount: 1 },
      { height: 20, datetime: new Date("2026-12-02T00:02:00Z"), hash: Buffer.from("20", "hex"), proposerAddress: "P", txCount: 1 }
    ]);
    await db.insert(DailyPrices).values([{ date: "2026-12-01", denom: "uakt", price: "2.5" }]);
    const [deployment] = await db
      .insert(Deployments)
      .values([buildDeployment(owner.id, "100"), buildDeployment(owner.id, "200")])
      .returning();
    const [group] = await db.insert(DeploymentGroups).values({ deploymentId: deployment.id, gseq: 1 }).returning();

    const bid = { deploymentId: deployment.id, gseq: 1, bseq: 0 };
    await db.insert(Bids).values([
      { ...bid, oseq: 1, providerAccountId: winner.id, price: "2", denom: "uakt", state: "active", createdHeight: 10 },
      { ...bid, oseq: 1, providerAccountId: loser.id, price: "3", denom: "uakt", state: "closed", createdHeight: 10, closedHeight: 20 },
      { ...bid, oseq: 2, providerAccountId: winner.id, price: "1.25", denom: "uact", state: "closed", createdHeight: 20, closedHeight: 30, closedBySettlement: true },
      { ...bid, oseq: 2, providerAccountId: loser.id, price: "1", denom: "uakt", state: "open", createdHeight: 20 },
      { ...bid, oseq: 3, providerAccountId: winner.id, price: "1", denom: "ibc/unknown", state: "open", createdHeight: 10 }
    ]);
    await db.insert(Leases).values([
      buildLease({ deploymentId: deployment.id, deploymentGroupId: group.id, oseq: 1, providerAccountId: winner.id }),
      buildLease({ deploymentId: deployment.id, deploymentGroupId: group.id, oseq: 2, providerAccountId: winner.id, closedHeight: 30 })
    ]);

    return { service: new DeploymentBidsService(db), db, deploymentId: deployment.id };
  }

  function buildDeployment(ownerAccountId: number, dseq: string) {
    return {
      ownerAccountId,
      dseq,
      denom: "uakt",
      deposit: "0",
      balance: "0",
      withdrawnAmount: "0",
      lastProcessedHeight: 10,
      createdHeight: 10,
      createdAt: new Date("2026-12-01T00:01:00Z"),
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
  }

  function buildLease(input: { deploymentId: number; deploymentGroupId: number; oseq: number; providerAccountId: number; closedHeight?: number }) {
    return {
      ...input,
      gseq: 1,
      bseq: 0,
      price: "1",
      denom: "uakt",
      predictedClosedHeight: "1000",
      createdHeight: 20,
      createdAt: new Date("2026-12-02T00:02:00Z"),
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
  }
});
