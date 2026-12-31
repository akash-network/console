import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Bids, Blocks, DailyPrices, DeploymentGroups, Deployments, Leases } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { ProviderLeasesService } from "@src/services/provider-leases/provider-leases.service";

describe(ProviderLeasesService.name, () => {
  it("lists a provider's leases newest first with their deployment, lifetime and dollar price", async () => {
    const { service } = await setup();

    const page = await service.list("akash1provider", { state: "all", limit: 10 });

    expect(page.nextCursor).toBeNull();
    expect(page.leases.map(lease => [lease.dseq, lease.oseq, lease.state])).toEqual([
      ["3", 2, "active"],
      ["3", 1, "closed"],
      ["2", 1, "closed"],
      ["1", 1, "active"]
    ]);
    expect(page.leases[2]).toEqual({
      owner: "akash1bob",
      dseq: "2",
      gseq: 1,
      oseq: 1,
      bseq: 0,
      state: "closed",
      price: { denom: "uakt", amount: "2.000000000000000000" },
      microUsdPerBlock: 5,
      createdHeight: 20,
      createdAt: "2026-12-01T00:02:00.000Z",
      closedHeight: 30,
      closedAt: "2026-12-01T00:03:00.000Z",
      predictedClosedHeight: "5000"
    });
    expect(page.leases[0]).toMatchObject({ owner: "akash1alice", price: { denom: "uact", amount: "1.500000000000000000" }, microUsdPerBlock: 1.5 });
    expect(page.leases[3]).toMatchObject({ microUsdPerBlock: null, closedHeight: null, closedAt: null });
  });

  it("calls a lease whose escrow ran out closed while it is still open on chain", async () => {
    const { service } = await setup();

    const active = await service.list("akash1provider", { state: "active", limit: 10 });
    const closed = await service.list("akash1provider", { state: "closed", limit: 10 });

    expect(active.leases.map(lease => [lease.dseq, lease.oseq])).toEqual([
      ["3", 2],
      ["1", 1]
    ]);
    expect(closed.leases.map(lease => [lease.dseq, lease.oseq, lease.closedHeight])).toEqual([
      ["3", 1, null],
      ["2", 1, 30]
    ]);
  });

  it("pages through the leases by key, ties on the creation block included", async () => {
    const { service } = await setup();

    const first = await service.list("akash1provider", { state: "all", limit: 1 });
    const second = await service.list("akash1provider", { state: "all", limit: 2, before: first.nextCursor! });
    const third = await service.list("akash1provider", { state: "all", limit: 2, before: second.nextCursor! });

    expect(first.leases.map(lease => [lease.dseq, lease.oseq])).toEqual([["3", 2]]);
    expect(second.leases.map(lease => [lease.dseq, lease.oseq])).toEqual([
      ["3", 1],
      ["2", 1]
    ]);
    expect(third).toEqual({ leases: [expect.objectContaining({ dseq: "1" })], nextCursor: null });
  });

  it("lists no leases for an address that is not indexed or never leased", async () => {
    const { service } = await setup();

    expect(await service.list("akash1stranger", { state: "all", limit: 10 })).toEqual({ leases: [], nextCursor: null });
    expect(await service.list("akash1alice", { state: "all", limit: 10 })).toEqual({ leases: [], nextCursor: null });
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

    const [provider, otherProvider, alice, bob] = await db
      .insert(Accounts)
      .values([{ address: "akash1provider" }, { address: "akash1other" }, { address: "akash1alice" }, { address: "akash1bob" }])
      .returning();
    await db
      .insert(Blocks)
      .values([10, 20, 30, 100].map(height => ({ height, datetime: new Date(height * 6000), hash: Buffer.from(`${height}`, "hex"), proposerAddress: "P", txCount: 1 })));
    await db.insert(DailyPrices).values({ date: "2026-12-01", denom: "uakt", price: "2.5" });
    const deployments = await db
      .insert(Deployments)
      .values([buildDeployment(alice.id, "1"), buildDeployment(bob.id, "2"), buildDeployment(alice.id, "3")])
      .returning();
    const groups = await db
      .insert(DeploymentGroups)
      .values(deployments.map(deployment => ({ deploymentId: deployment.id, gseq: 1 })))
      .returning();
    const leaseOf = (index: number) => ({ deploymentId: deployments[index].id, deploymentGroupId: groups[index].id, providerAccountId: provider.id });

    await db.insert(Leases).values([
      buildLease({ ...leaseOf(0), oseq: 1, denom: "uakt", createdHeight: 10, createdAt: "2026-11-30T00:00:00Z", predictedClosedHeight: "1000" }),
      buildLease({ ...leaseOf(1), oseq: 1, denom: "uakt", price: "2", createdHeight: 20, closedHeight: 30, closedAt: "2026-12-01T00:03:00Z" }),
      buildLease({ ...leaseOf(2), oseq: 1, denom: "uact", createdHeight: 20, predictedClosedHeight: "100" }),
      buildLease({ ...leaseOf(2), oseq: 2, denom: "uact", createdHeight: 30, predictedClosedHeight: "101" }),
      buildLease({ ...leaseOf(0), oseq: 2, denom: "uakt", createdHeight: 40, providerAccountId: otherProvider.id })
    ]);

    return { service: new ProviderLeasesService(db) };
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

  function buildLease(input: {
    deploymentId: number;
    deploymentGroupId: number;
    providerAccountId: number;
    oseq: number;
    denom: string;
    createdHeight: number;
    price?: string;
    createdAt?: string;
    closedHeight?: number;
    closedAt?: string;
    predictedClosedHeight?: string;
  }) {
    return {
      ...input,
      gseq: 1,
      bseq: 0,
      price: input.price ?? "1.5",
      predictedClosedHeight: input.predictedClosedHeight ?? "5000",
      createdAt: new Date(input.createdAt ?? "2026-12-01T00:02:00Z"),
      closedAt: input.closedAt === undefined ? null : new Date(input.closedAt),
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
  }
});
