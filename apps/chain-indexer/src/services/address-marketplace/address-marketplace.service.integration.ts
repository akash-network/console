import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Blocks, DeploymentGroups, Deployments, Leases, Providers } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { AddressMarketplaceService } from "@src/services/address-marketplace/address-marketplace.service";

const RESOURCES = { cpuUnits: 0, gpuUnits: 0, memoryBytes: 0, ephemeralStorageBytes: 0, persistentStorageBytes: 0 };

describe(AddressMarketplaceService.name, () => {
  it("totals what the address's leases cost up to their close, the end of their funds or the latest block", async () => {
    const { service } = await setup();

    expect(await service.readTotals("akash1alice")).toEqual({
      deployments: { total: 3, active: 1 },
      spending: [
        { hardware: "gpu", denom: "uact", amount: "181", leases: 2, activeLeases: 1, amountPerBlock: "2.000000000000000000" },
        { hardware: "cpu", denom: "uakt", amount: "30", leases: 1, activeLeases: 0, amountPerBlock: "0" }
      ],
      provider: null
    });
  });

  it("totals what the leases of the address's provider earned", async () => {
    const { service } = await setup();

    expect(await service.readTotals("akash1provider")).toEqual({
      deployments: { total: 0, active: 0 },
      spending: [],
      provider: {
        hostUri: "https://provider.example:8443",
        isRegistered: true,
        earnings: [
          { hardware: "gpu", denom: "uact", amount: "181", leases: 2, activeLeases: 1, amountPerBlock: "2.000000000000000000" },
          { hardware: "cpu", denom: "uakt", amount: "35", leases: 2, activeLeases: 0, amountPerBlock: "0" }
        ]
      }
    });
  });

  it("keeps the earnings of a provider that was deleted", async () => {
    const { service, db } = await setup();
    await db.update(Providers).set({ deletedHeight: 90 });

    expect((await service.readTotals("akash1provider")).provider).toMatchObject({ isRegistered: false, earnings: [{ leases: 2 }, { leases: 2 }] });
  });

  it("has nothing to total for an address the chain never saw, or before the first block", async () => {
    const { service, db } = await setup();
    const nothing = { deployments: { total: 0, active: 0 }, spending: [], provider: null };

    expect(await service.readTotals("akash1nobody")).toEqual(nothing);
    await db.delete(Blocks);
    expect(await service.readTotals("akash1alice")).toEqual(nothing);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [Leases, DeploymentGroups, Deployments, Providers, Accounts, Blocks]) {
      await db.delete(table);
    }

    const [provider, alice, bob] = await db
      .insert(Accounts)
      .values([{ address: "akash1provider" }, { address: "akash1alice" }, { address: "akash1bob" }])
      .returning();
    await db
      .insert(Providers)
      .values({ ownerAccountId: provider.id, hostUri: "https://provider.example:8443", attributes: [], lastProcessedHeight: 1, createdHeight: 1 });
    await db.insert(Blocks).values({ height: 100, datetime: new Date("2026-12-22T00:00:00Z"), hash: Buffer.from([1]), proposerAddress: "P", txCount: 0 });

    const deploymentOf = (ownerAccountId: number, dseq: string, closing: { closedHeight?: number; leasesClosedHeight?: number } = {}) => ({
      ...RESOURCES,
      ...closing,
      ownerAccountId,
      dseq,
      denom: "uact",
      deposit: "0",
      balance: "0",
      withdrawnAmount: "0",
      lastProcessedHeight: 10,
      createdHeight: 10,
      createdAt: new Date("2026-12-01T00:00:00Z")
    });
    const deployments = await db
      .insert(Deployments)
      .values([
        deploymentOf(alice.id, "1"),
        deploymentOf(alice.id, "2", { closedHeight: 40 }),
        deploymentOf(alice.id, "3", { leasesClosedHeight: 30 }),
        deploymentOf(bob.id, "4")
      ])
      .returning();
    const groups = await db
      .insert(DeploymentGroups)
      .values(deployments.map(({ id }) => ({ deploymentId: id, gseq: 1 })))
      .returning();
    const leaseOf = (index: number, lease: { denom: string; price: string; gpuUnits?: number; closedHeight?: number; predictedClosedHeight: string }) => ({
      ...RESOURCES,
      ...lease,
      deploymentId: deployments[index].id,
      deploymentGroupId: groups[index].id,
      providerAccountId: provider.id,
      gseq: 1,
      oseq: 1,
      createdHeight: 10,
      createdAt: new Date("2026-12-01T00:00:00Z")
    });
    await db
      .insert(Leases)
      .values([
        leaseOf(0, { denom: "uact", price: "2", gpuUnits: 1, predictedClosedHeight: "1000" }),
        leaseOf(1, { denom: "uact", price: "0.055", gpuUnits: 2, closedHeight: 40, predictedClosedHeight: "1000" }),
        leaseOf(2, { denom: "uakt", price: "1.5", closedHeight: 30, predictedClosedHeight: "1000" }),
        leaseOf(3, { denom: "uakt", price: "0.1", predictedClosedHeight: "60" })
      ]);

    return { service: new AddressMarketplaceService(db), db };
  }
});
