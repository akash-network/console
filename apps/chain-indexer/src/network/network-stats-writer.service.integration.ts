import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Accounts, DeploymentGroups, Deployments, Leases, NetworkBlockTotals, NetworkLeaseExpiries, NetworkRollups, NetworkState } from "@src/db/schema";
import type { DayCloseUsdService } from "@src/network/day-close-usd.service";
import { LeaseExpiryStore } from "@src/network/lease-expiry-store.service";
import { NetworkStatsWriter } from "@src/network/network-stats-writer.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

describe(NetworkStatsWriter.name, () => {
  it("resyncs the active side from the leases open with a predicted close above the watermark", async () => {
    const { writer, db } = await setup();

    await db.transaction(tx => writer.resyncActive(tx));

    const [state] = await db.select().from(NetworkState);
    expect(state).toMatchObject({
      lastAggregatedHeight: 300,
      activeLeaseCount: 1,
      activeCpuUnits: 100,
      activeMemoryBytes: 64,
      activeUaktRate: "0.000000000000000000",
      activeUusdcRate: "0.000000000000000000",
      activeUactRate: "2.349334000000000000",
      totalUactSpent: "42.000000000000000000"
    });
    expect(await db.select().from(NetworkLeaseExpiries)).toEqual([
      {
        height: "500",
        leaseCount: 1,
        cpuUnits: 100,
        gpuUnits: 0,
        memoryBytes: 64,
        ephemeralStorageBytes: 0,
        persistentStorageBytes: 0,
        uaktRate: "0.000000000000000000",
        uusdcRate: "0.000000000000000000",
        uactRate: "2.349334000000000000"
      }
    ]);
  });

  it("keeps the totals of the block it aggregated and drops the ones a day close leaves more than three days behind", async () => {
    const { writer, db } = await setup();
    const dayMs = 24 * 3_600_000;
    const blockTotals = (height: number, datetime: Date) => ({
      height,
      datetime,
      activeLeaseCount: 1,
      totalLeaseCount: 1,
      totalTxCount: 1,
      activeCpuUnits: 1,
      activeGpuUnits: 0,
      activeMemoryBytes: 1,
      activeEphemeralStorageBytes: 0,
      activePersistentStorageBytes: 0,
      totalUaktSpent: "1",
      totalUusdcSpent: "0",
      totalUactSpent: "1"
    });
    await db.insert(NetworkBlockTotals).values([blockTotals(100, new Date(Date.now() - 5 * dayMs)), blockTotals(200, new Date(Date.now() - dayMs))]);
    const tomorrow = new Date(Date.now() + dayMs);

    await db.transaction(tx => writer.write(tx, [{ height: 301, datetime: tomorrow, transactions: [{}, {}] }], []));

    expect(await db.select().from(NetworkBlockTotals).orderBy(NetworkBlockTotals.height)).toEqual([
      expect.objectContaining({ height: 200 }),
      {
        height: 301,
        datetime: tomorrow,
        activeLeaseCount: 5,
        totalLeaseCount: 0,
        totalTxCount: 2,
        activeCpuUnits: 999,
        activeGpuUnits: 0,
        activeMemoryBytes: 0,
        activeEphemeralStorageBytes: 0,
        activePersistentStorageBytes: 0,
        totalUaktSpent: "13.035221000000000000",
        totalUusdcSpent: "0.000000000000000000",
        totalUactSpent: "36.185239000000000000"
      }
    ]);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(NetworkBlockTotals);
    await db.delete(NetworkRollups);
    await db.delete(NetworkLeaseExpiries);
    await db.delete(NetworkState);
    await db.delete(Leases);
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
        dseq: "1",
        denom: "uact",
        deposit: "0",
        balance: "0",
        withdrawnAmount: "0",
        lastProcessedHeight: 10,
        createdHeight: 10,
        createdAt: new Date(),
        cpuUnits: 0,
        gpuUnits: 0,
        memoryBytes: 0,
        ephemeralStorageBytes: 0,
        persistentStorageBytes: 0
      })
      .returning();
    const [group] = await db.insert(DeploymentGroups).values({ deploymentId: deployment.id, gseq: 1 }).returning();
    const lease = (oseq: number, input: { price: string; denom: string; predictedClosedHeight: string; closedHeight: number | null }) => ({
      deploymentId: deployment.id,
      deploymentGroupId: group.id,
      gseq: 1,
      oseq,
      providerAccountId: provider.id,
      createdHeight: 12,
      createdAt: new Date(),
      cpuUnits: 100,
      gpuUnits: 0,
      memoryBytes: 64,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0,
      ...input
    });
    await db
      .insert(Leases)
      .values([
        lease(1, { price: "2.349334", denom: "uact", predictedClosedHeight: "500", closedHeight: null }),
        lease(2, { price: "7", denom: "uakt", predictedClosedHeight: "300", closedHeight: null }),
        lease(3, { price: "9", denom: "uakt", predictedClosedHeight: "900", closedHeight: 250 })
      ]);
    await db.insert(NetworkState).values({
      id: 1,
      lastAggregatedHeight: 300,
      lastAggregatedAt: new Date(),
      activeLeaseCount: 5,
      activeCpuUnits: 999,
      totalUactSpent: "42",
      activeUaktRate: "13.035221",
      activeUactRate: "-5.814761"
    });
    await db.insert(NetworkLeaseExpiries).values({ height: "777", leaseCount: 4, uaktRate: "13.035221" });

    const writer = new NetworkStatsWriter(mock<DayCloseUsdService>(), new LeaseExpiryStore(), mock<LoggerService>());
    return { writer, db };
  }
});
