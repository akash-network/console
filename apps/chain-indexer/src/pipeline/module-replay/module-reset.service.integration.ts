import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import {
  AccountBalances,
  Accounts,
  ActMigrationQueue,
  BalanceChanges,
  BmeStatusChanges,
  BmeSupplyTotals,
  Delegations,
  Deployments,
  IndexerState,
  LeaseMemoDeployments,
  Providers,
  SinkTotalsSnapshots,
  SinkTransfers,
  StakeChanges,
  StakingUnbondings
} from "@src/db/schema";
import { ModuleResetService } from "@src/pipeline/module-replay/module-reset.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe(ModuleResetService.name, () => {
  it("empties every table of the module and nothing else", async () => {
    const { service, db, accountId } = await setup();
    await db.insert(Providers).values({ ownerAccountId: accountId, hostUri: "https://p.example", attributes: [], lastProcessedHeight: 1, createdHeight: 1 });
    await db.insert(AccountBalances).values({ accountId, denom: "uakt", amount: "1" });

    await db.transaction(tx => service.reset(tx, "provider"));

    expect(await db.select().from(Providers)).toEqual([]);
    expect(await db.select().from(AccountBalances)).toHaveLength(1);
    expect(await db.select().from(Accounts)).toHaveLength(1);
  });

  it("clears the act migration markers and queue and the folded lease memo deployments together with the akash tables", async () => {
    const { service, db, accountId } = await setup();
    const [deployment] = await db
      .insert(Deployments)
      .values({
        ownerAccountId: accountId,
        dseq: "1",
        denom: "uakt",
        deposit: "0",
        balance: "0",
        withdrawnAmount: "0",
        lastProcessedHeight: 1,
        createdHeight: 1,
        createdAt: new Date(),
        cpuUnits: 0,
        gpuUnits: 0,
        memoryBytes: 0,
        ephemeralStorageBytes: 0,
        persistentStorageBytes: 0
      })
      .returning();
    await db.insert(ActMigrationQueue).values({ position: 1, deploymentId: deployment.id });
    await db.insert(LeaseMemoDeployments).values({ memo: "managed wallet tx", deploymentId: deployment.id, lastLeaseHeight: 5 });
    await db.insert(IndexerState).values([
      { stream: "act-migration:upgrade", lastHeight: 5, updatedAt: new Date() },
      { stream: "lease-memo-deployments", lastHeight: 5, updatedAt: new Date() },
      { stream: "sync", lastHeight: 9, updatedAt: new Date() }
    ]);

    await db.transaction(tx => service.reset(tx, "akash"));

    expect(await db.select().from(Deployments)).toEqual([]);
    expect(await db.select().from(ActMigrationQueue)).toEqual([]);
    expect(await db.select().from(LeaseMemoDeployments)).toEqual([]);
    expect((await db.select().from(IndexerState)).map(row => row.stream)).toEqual(["sync"]);
  });

  it("empties the bme supply totals with the bme events so a replay rebuilds them from zero", async () => {
    const { service, db } = await setup();
    await db.delete(BmeSupplyTotals);
    await db
      .insert(BmeSupplyTotals)
      .values({ height: 5, vaultUakt: "9", totalUaktBurnedForUact: "1", totalUactMinted: "2", totalUactBurnedForUakt: "3", totalUaktReminted: "4" });
    await db
      .insert(BmeStatusChanges)
      .values({ height: 5, ordinal: 0, previousStatus: "mint_status_healthy", newStatus: "mint_status_warning", collateralRatio: "1.75" })
      .onConflictDoNothing();

    await db.transaction(tx => service.reset(tx, "bme"));

    expect(await db.select().from(BmeSupplyTotals)).toEqual([]);
    expect(await db.select().from(BmeStatusChanges)).toEqual([]);
  });

  it("empties the sink transfers and totals so a replay rebuilds them", async () => {
    const { service, db, accountId } = await setup();
    await db.delete(SinkTotalsSnapshots);
    await db.insert(SinkTransfers).values({
      height: 5,
      sequence: 1,
      ownerAccountId: accountId,
      recipient: "CA7haEbmqKYBY7XtQLQzhDYHH1fNrf7Gop3Xshq7Qa8v",
      amount: "10",
      status: "minted",
      statusHeight: 6,
      lastChangeHeight: 6,
      lastChangeOrdinal: 0
    });
    await db.insert(SinkTotalsSnapshots).values({
      height: 5,
      pendingAmount: "0",
      pendingCount: 0,
      mintedAmount: "10",
      mintedCount: 1,
      voidedAmount: "0",
      voidedCount: 0,
      refundPendingAmount: "0",
      refundPendingCount: 0,
      refundedAmount: "0",
      refundedCount: 0
    });

    await db.transaction(tx => service.reset(tx, "sink"));

    expect(await db.select().from(SinkTransfers)).toEqual([]);
    expect(await db.select().from(SinkTotalsSnapshots)).toEqual([]);
    expect(await db.select().from(Accounts)).toHaveLength(1);
  });

  it("empties the unbonding log and the stake changes and leaves the staking snapshot's tables alone", async () => {
    const { service, db, accountId } = await setup();
    await db.insert(StakingUnbondings).values({
      height: 5,
      ordinal: 0,
      txIndex: 0,
      type: "unbond",
      delegatorAccountId: accountId,
      validatorOperatorAddress: "akashvaloper1validator",
      amount: "10",
      completionTime: new Date("2026-12-04T14:50:09Z")
    });
    await db
      .insert(StakeChanges)
      .values({ height: 5, ordinal: 0, txIndex: 0, type: "undelegate", delegatorAccountId: accountId, validatorAccountId: accountId, amount: "10" });
    await db.insert(Delegations).values({ delegatorAccountId: accountId, validatorOperatorAddress: "akashvaloper1validator", shares: "10" });

    await db.transaction(tx => service.reset(tx, "staking"));

    expect(await db.select().from(StakingUnbondings)).toEqual([]);
    expect(await db.select().from(StakeChanges)).toEqual([]);
    expect(await db.select().from(Delegations)).toHaveLength(1);
  });

  it("drops the genesis marker with the balance tables so the seed can run again", async () => {
    const { service, db, accountId } = await setup();
    await db.insert(BalanceChanges).values({ accountId, denom: "uakt", delta: "1", balanceAfter: "1", reason: "genesis", height: 1, eventIndex: 0 });
    await db.insert(IndexerState).values({ stream: "genesis", lastHeight: 1, updatedAt: new Date() });

    await db.transaction(tx => service.reset(tx, "balance"));

    expect(await db.select().from(BalanceChanges)).toEqual([]);
    expect(await db.select().from(IndexerState)).toEqual([]);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE cosmos.accounts CASCADE`);
    await db.delete(IndexerState);
    const [account] = await db
      .insert(Accounts)
      .values({ address: `akash1reset${Date.now()}` })
      .returning();
    const service = container.resolve(ModuleResetService);
    return { service, db, accountId: account.id };
  }
});
