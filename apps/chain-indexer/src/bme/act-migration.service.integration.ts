import { asc } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { ActMigrationService } from "@src/bme/act-migration.service";
import { IBC_USDC_DENOMS } from "@src/bme/act-migration-deriver";
import {
  Accounts,
  ActMigrationQueue,
  ActMigrationState,
  DeploymentGroupResources,
  DeploymentGroups,
  Deployments,
  IndexerState,
  Leases
} from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

const CREATED_AT = new Date("2026-04-20T00:00:00Z");

describe(ActMigrationService.name, () => {
  it("drains a lease whose payment was left open with its deployment, and leaves a lease closed for good as it was", async () => {
    const { service, db, deploymentId } = await setup({ denom: "uakt", balance: "100.5", resourcePriceDenom: "uakt" });
    await db.insert(ActMigrationQueue).values({ position: 0, deploymentId });

    const outcome = await db.transaction(tx =>
      service.applySegment(tx, {
        blocks: [],
        step: { kind: "drain", height: 2552660, aktUsdRate: "0.5", bankTotals: { burnedUakt: 115n, burnedUsdc: 0n, mintedUact: 57n }, validatable: true },
        observations: { lastAktUsdPrice: null }
      })
    );

    expect(outcome).toEqual({ queueRemaining: 0, drained: true });
    expect(await readLeases(db)).toEqual([
      { gseq: 1, denom: "uact", price: "5.000000000000000000", balance: "4.250000000000000000" },
      { gseq: 2, denom: "uact", price: "2.000000000000000000", balance: "3.125000000000000000" },
      { gseq: 3, denom: "uakt", price: "2.000000000000000000", balance: "0.750000000000000000" }
    ]);
  });

  it("drains a deployment that overdrew before its slot, with the lease the overdraw closed and none closed earlier", async () => {
    const { service, db, deploymentId } = await setup({ denom: "uakt", balance: "0", resourcePriceDenom: "uakt", overdrawnAt: 2552655 });
    await db.insert(ActMigrationQueue).values({ position: 0, deploymentId });

    const outcome = await db.transaction(tx =>
      service.applySegment(tx, {
        blocks: [],
        step: { kind: "drain", height: 2552660, aktUsdRate: "0.5", bankTotals: { burnedUakt: 14n, burnedUsdc: 0n, mintedUact: 7n }, validatable: true },
        observations: { lastAktUsdPrice: null }
      })
    );

    expect(outcome).toEqual({ queueRemaining: 0, drained: true });
    expect(await readLeases(db)).toEqual([
      { gseq: 1, denom: "uact", price: "5.000000000000000000", balance: "4.250000000000000000" },
      { gseq: 2, denom: "uact", price: "2.000000000000000000", balance: "3.125000000000000000" },
      { gseq: 3, denom: "uakt", price: "2.000000000000000000", balance: "0.750000000000000000" }
    ]);
    expect(await db.select({ denom: Deployments.denom }).from(Deployments)).toEqual([{ denom: "uact" }]);
  });

  it("renames an axlUSDC lease whose payment was left open at the upgrade, and counts its balance in the block's totals", async () => {
    const { service, db, logger } = await setup({ denom: "uusdc", balance: "20.5", resourcePriceDenom: IBC_USDC_DENOMS[0] });

    await db.transaction(tx =>
      service.applySegment(tx, {
        blocks: [],
        step: { kind: "upgrade", height: 2552650, bankTotals: { burnedUakt: 0n, burnedUsdc: 35n, mintedUact: 35n }, validatable: true },
        observations: { lastAktUsdPrice: null }
      })
    );

    expect((await readLeases(db)).map(lease => ({ gseq: lease.gseq, denom: lease.denom }))).toEqual([
      { gseq: 1, denom: "uact" },
      { gseq: 2, denom: "uact" },
      { gseq: 3, denom: "uusdc" }
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  async function readLeases(db: ChainDatabase) {
    return await db.select({ gseq: Leases.gseq, denom: Leases.denom, price: Leases.price, balance: Leases.balance }).from(Leases).orderBy(asc(Leases.gseq));
  }

  async function setup(input: { denom: string; balance: string; resourcePriceDenom: string; overdrawnAt?: number }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(ActMigrationQueue);
    await db.delete(ActMigrationState);
    await db.delete(IndexerState);
    await db.delete(Leases);
    await db.delete(DeploymentGroupResources);
    await db.delete(DeploymentGroups);
    await db.delete(Deployments);
    await db.delete(Accounts);

    const [owner, provider] = await db
      .insert(Accounts)
      .values([{ address: "akash1owner" }, { address: "akash1provider" }])
      .returning();
    const [deployment] = await db
      .insert(Deployments)
      .values({
        ownerAccountId: owner.id,
        dseq: "42",
        denom: input.denom,
        deposit: "500",
        balance: input.balance,
        withdrawnAmount: "0",
        lastProcessedHeight: 60,
        createdHeight: 10,
        createdAt: CREATED_AT,
        closedHeight: input.overdrawnAt ?? null,
        closedAt: input.overdrawnAt === undefined ? null : CREATED_AT,
        closeReason: input.overdrawnAt === undefined ? null : "overdrawn",
        cpuUnits: 0,
        gpuUnits: 0,
        memoryBytes: 0,
        ephemeralStorageBytes: 0,
        persistentStorageBytes: 0
      })
      .returning();
    const groups = await db
      .insert(DeploymentGroups)
      .values([1, 2, 3].map(gseq => ({ deploymentId: deployment.id, gseq })))
      .returning();
    await db.insert(DeploymentGroupResources).values({
      deploymentGroupId: groups[0].id,
      idx: 0,
      count: 1,
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0,
      price: "1",
      priceDenom: input.resourcePriceDenom
    });

    const leases = [
      { gseq: 1, price: "10", balance: "8.5", closedHeight: input.overdrawnAt ?? null, paymentLeftOpen: false },
      { gseq: 2, price: "4", balance: "6.25", closedHeight: 50, paymentLeftOpen: true },
      { gseq: 3, price: "2", balance: "0.75", closedHeight: 55, paymentLeftOpen: false }
    ];
    await db.insert(Leases).values(
      leases.map(lease => ({
        deploymentId: deployment.id,
        deploymentGroupId: groups[lease.gseq - 1].id,
        gseq: lease.gseq,
        oseq: 1,
        providerAccountId: provider.id,
        price: lease.price,
        denom: input.denom,
        balance: lease.balance,
        predictedClosedHeight: "1000",
        createdHeight: 20,
        createdAt: CREATED_AT,
        closedHeight: lease.closedHeight,
        closedAt: lease.closedHeight === null ? null : CREATED_AT,
        paymentLeftOpen: lease.paymentLeftOpen,
        cpuUnits: 0,
        gpuUnits: 0,
        memoryBytes: 0,
        ephemeralStorageBytes: 0,
        persistentStorageBytes: 0
      }))
    );

    const logger = mock<LoggerService>();
    return { service: new ActMigrationService(db, logger), db, logger, deploymentId: deployment.id };
  }
});
