import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { decFromInt, decFromString, decToString } from "@src/akash/dec";
import type { NetworkBlockDelta, NetworkContribution } from "@src/akash/network-delta";
import { Leases, NetworkBlockTotals, NetworkRollups, NetworkState, Providers } from "@src/db/schema";
import type { DayCloseUsdService } from "@src/network/day-close-usd.service";
import type { LeaseExpiryStore } from "@src/network/lease-expiry-store.service";
import { NetworkStatsWriter } from "@src/network/network-stats-writer.service";
import type { ChainTransaction } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

describe(NetworkStatsWriter.name, () => {
  it("lazily initializes the singleton row with the watermark just below the first block", async () => {
    const { writer, tx, inserts, updates } = setup();

    await writer.write(tx, [block(100, "2026-08-13T10:00:00Z")], []);

    expect(rowsFor(inserts, NetworkState)).toEqual([
      expect.objectContaining({ id: 1, lastAggregatedHeight: 99, lastAggregatedAt: new Date("2026-08-13T10:00:00Z") })
    ]);
    expect(updates).toEqual([
      expect.objectContaining({ lastAggregatedHeight: 100, lastAggregatedAt: new Date("2026-08-13T10:00:00Z"), activeProviderCount: 5 })
    ]);
  });

  it("applies block deltas onto the running state", async () => {
    const { writer, tx, updates } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }) });

    await writer.write(
      tx,
      [block(101, "2026-08-13T10:00:00Z")],
      [
        delta(101, {
          leasesCreated: 2,
          activeLeaseDelta: 1,
          cpuUnitsDelta: 2000,
          gpuUnitsDelta: 1,
          memoryBytesDelta: 1024,
          ephemeralStorageBytesDelta: 100,
          persistentStorageBytesDelta: 50,
          rateDeltaByDenom: new Map([
            ["uakt", decFromInt(900)],
            ["uusdc", decFromInt(30)]
          ])
        })
      ]
    );

    expect(updates).toEqual([
      {
        lastAggregatedHeight: 101,
        lastAggregatedAt: new Date("2026-08-13T10:00:00Z"),
        activeLeaseCount: 4,
        totalLeaseCount: 12,
        totalTxCount: 40,
        activeProviderCount: 5,
        activeCpuUnits: 12000,
        activeGpuUnits: 3,
        activeMemoryBytes: 11024,
        activeEphemeralStorageBytes: 1100,
        activePersistentStorageBytes: 1050,
        totalUaktSpent: decToString(decFromInt(1900)),
        totalUusdcSpent: decToString(decFromInt(30)),
        totalUactSpent: decToString(0n),
        activeUaktRate: decToString(decFromInt(900)),
        activeUusdcRate: decToString(decFromInt(30)),
        activeUactRate: decToString(0n)
      }
    ]);
  });

  it("accrues one block of spend at the active leases' price for every aggregated block", async () => {
    const { writer, tx, updates } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100, activeUactRate: decToString(decFromInt(7)) }) });

    await writer.write(tx, [block(101, "2026-08-13T10:00:00Z"), block(102, "2026-08-13T10:00:06Z"), block(103, "2026-08-13T10:00:12Z")], []);

    expect(updates[0]).toMatchObject({ totalUactSpent: decToString(decFromInt(21)), activeUactRate: decToString(decFromInt(7)) });
  });

  it("adds the transactions of every aggregated block to the running transaction count", async () => {
    const { writer, tx, updates } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100, totalTxCount: 40 }) });

    await writer.write(tx, [block(101, "2026-08-13T10:00:00Z", 2), block(102, "2026-08-13T10:00:06Z"), block(103, "2026-08-13T10:00:12Z", 3)], []);

    expect(updates).toEqual([expect.objectContaining({ lastAggregatedHeight: 103, totalTxCount: 45 })]);
  });

  it("leaves out the transactions of a block already aggregated", async () => {
    const { writer, tx, updates } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100, totalTxCount: 40 }) });

    await writer.write(tx, [block(100, "2026-08-13T09:59:54Z", 5), block(101, "2026-08-13T10:00:00Z", 1)], []);

    expect(updates).toEqual([expect.objectContaining({ lastAggregatedHeight: 101, totalTxCount: 41 })]);
  });

  it("closes a day with the transaction count as of its last block", async () => {
    const { writer, tx, inserts, updates } = setup({
      stateRow: stateRow({ lastAggregatedHeight: 100, lastAggregatedAt: new Date("2026-08-13T23:59:55Z"), totalTxCount: 40 })
    });

    await writer.write(tx, [block(101, "2026-08-14T00:00:05Z", 7)], []);

    expect(rowsFor(inserts, NetworkRollups)).toEqual([expect.objectContaining({ date: "2026-08-13", closeHeight: 100, totalTxCount: 40 })]);
    expect(updates).toEqual([expect.objectContaining({ totalTxCount: 47 })]);
  });

  it("drops the leases scheduled to expire at a block even when nothing happens on chain there", async () => {
    const { writer, tx, updates, expiries } = setup({
      stateRow: stateRow({ lastAggregatedHeight: 100, activeUaktRate: decToString(decFromInt(10)) }),
      schedule: new Map([[102n, contribution({ leaseCount: 1, cpuUnits: 2000, uakt: 4 })]])
    });

    await writer.write(tx, [block(101, "2026-08-13T10:00:00Z"), block(102, "2026-08-13T10:00:06Z"), block(103, "2026-08-13T10:00:12Z")], []);

    expect(expiries.takeDue).toHaveBeenCalledWith(tx, 100, 103);
    expect(updates[0]).toMatchObject({
      activeLeaseCount: 2,
      activeCpuUnits: 8000,
      activeUaktRate: decToString(decFromInt(6)),
      totalUaktSpent: decToString(decFromInt(1000 + 10 + 6 + 6))
    });
  });

  it("expires a lease scheduled within the same batch and saves later expiries for the next batches", async () => {
    const { writer, tx, updates, expiries } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }) });
    const lease = contribution({ leaseCount: 1, cpuUnits: 500, uakt: 3 });
    const laterLease = contribution({ leaseCount: 1, cpuUnits: 100, uakt: 1 });

    await writer.write(
      tx,
      [block(101, "2026-08-13T10:00:00Z"), block(102, "2026-08-13T10:00:06Z")],
      [
        delta(101, {
          activeLeaseDelta: 2,
          cpuUnitsDelta: 600,
          rateDeltaByDenom: new Map([["uakt", decFromInt(4)]]),
          expiryAdjustments: new Map([
            [102n, lease],
            [900n, laterLease]
          ])
        })
      ]
    );

    expect(updates[0]).toMatchObject({
      activeLeaseCount: 4,
      activeCpuUnits: 10100,
      activeUaktRate: decToString(decFromInt(1)),
      totalUaktSpent: decToString(decFromInt(1005))
    });
    expect(expiries.addLater).toHaveBeenCalledWith(tx, new Map([[900n, laterLease]]));
  });

  it("saves nothing for a later height whose adjustments cancel out within the batch", async () => {
    const { writer, tx, expiries } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }) });
    const lease = contribution({ leaseCount: 1, cpuUnits: 500, uakt: 3 });
    const cancelled = contribution({ leaseCount: -1, cpuUnits: -500, uakt: -3 });

    await writer.write(
      tx,
      [block(101, "2026-08-13T10:00:00Z"), block(102, "2026-08-13T10:00:06Z")],
      [delta(101, { expiryAdjustments: new Map([[900n, lease]]) }), delta(102, { expiryAdjustments: new Map([[900n, cancelled]]) })]
    );

    expect(expiries.addLater).toHaveBeenCalledWith(tx, new Map());
  });

  it("skips a block at exactly the watermark", async () => {
    const { writer, tx, updates, expiries } = setup({ stateRow: stateRow({ lastAggregatedHeight: 101 }) });

    await writer.write(tx, [block(101, "2026-08-13T10:00:00Z")], [delta(101, { activeLeaseDelta: 1 })]);

    expect(updates).toEqual([]);
    expect(expiries.takeDue).not.toHaveBeenCalled();
  });

  it("warns and drops a price in an unknown denom", async () => {
    const { writer, tx, updates, logger } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }) });

    await writer.write(tx, [block(101, "2026-08-13T10:00:00Z")], [delta(101, { rateDeltaByDenom: new Map([["ibc/deadbeef", decFromInt(5)]]) })]);

    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "NETWORK_STATS_UNKNOWN_SPEND_DENOM", denom: "ibc/deadbeef" }));
    expect(updates[0]).toMatchObject({ totalUaktSpent: decToString(decFromInt(1000)) });
  });

  it("closes the previous day when a batch crosses a UTC boundary", async () => {
    const { writer, tx, inserts, dayCloseUsd } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }), providerCounts: [4, 5] });

    await writer.write(
      tx,
      [block(101, "2026-08-13T23:59:55Z"), block(102, "2026-08-14T00:00:05Z")],
      [delta(101, { leasesCreated: 1, activeLeaseDelta: 1, rateDeltaByDenom: new Map([["uakt", decFromInt(100)]]) })]
    );

    expect(rowsFor(inserts, NetworkRollups)).toEqual([
      {
        date: "2026-08-13",
        closeHeight: 101,
        closeAt: new Date("2026-08-13T23:59:55Z"),
        activeLeaseCount: 4,
        totalLeaseCount: 11,
        totalTxCount: 40,
        dailyLeaseCount: 11,
        activeProviderCount: 4,
        activeCpuUnits: 10000,
        activeGpuUnits: 2,
        activeMemoryBytes: 10000,
        activeEphemeralStorageBytes: 1000,
        activePersistentStorageBytes: 1000,
        totalUaktSpent: decToString(decFromInt(1100)),
        totalUusdcSpent: decToString(0n),
        totalUactSpent: decToString(0n),
        dailyUaktSpent: decToString(decFromInt(1100)),
        dailyUusdcSpent: decToString(0n),
        dailyUactSpent: decToString(0n)
      }
    ]);
    expect(dayCloseUsd.recompute).toHaveBeenCalledWith(tx, "2026-08-13");
  });

  it("closes a day whose last block belongs to a previous batch", async () => {
    const { writer, tx, inserts } = setup({
      stateRow: stateRow({ lastAggregatedHeight: 100, lastAggregatedAt: new Date("2026-08-13T23:59:55Z") })
    });

    await writer.write(tx, [block(101, "2026-08-14T00:00:05Z")], []);

    expect(rowsFor(inserts, NetworkRollups)).toEqual([
      expect.objectContaining({ date: "2026-08-13", closeHeight: 100, closeAt: new Date("2026-08-13T23:59:55Z") })
    ]);
  });

  it("computes daily deltas against the previous rollup row", async () => {
    const { writer, tx, inserts } = setup({
      stateRow: stateRow({ lastAggregatedHeight: 100, lastAggregatedAt: new Date("2026-08-13T23:59:55Z") }),
      rollups: [rollupRow({ date: "2026-08-12", totalLeaseCount: 8, totalUaktSpent: decToString(decFromInt(400)) })]
    });

    await writer.write(tx, [block(101, "2026-08-14T00:00:05Z")], []);

    expect(rowsFor(inserts, NetworkRollups)).toEqual([
      expect.objectContaining({
        date: "2026-08-13",
        dailyLeaseCount: 2,
        dailyUaktSpent: decToString(decFromInt(600)),
        totalUaktSpent: decToString(decFromInt(1000))
      })
    ]);
  });

  it("closes each crossed day once and only for days that had blocks", async () => {
    const { writer, tx, inserts } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }), providerCounts: [5, 5, 5] });

    await writer.write(tx, [block(101, "2026-08-13T23:59:55Z"), block(102, "2026-08-16T00:00:05Z"), block(103, "2026-08-17T00:00:05Z")], []);

    expect(rowsFor(inserts, NetworkRollups).map(row => [row.date, row.closeHeight])).toEqual([
      ["2026-08-13", 101],
      ["2026-08-16", 102]
    ]);
  });

  it("carries the provider count forward while the provider module is under replay", async () => {
    const { writer, tx, updates, inserts } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100, activeProviderCount: 4 }), providerCounts: [9, 9] });

    await writer.write(tx, [block(101, "2026-08-14T00:00:01Z")], [], { providerCountFrozen: true });

    expect(updates[0]).toEqual(expect.objectContaining({ activeProviderCount: 4 }));
    expect(inserts.find(insert => insert.table === NetworkRollups)?.rows[0]).toEqual(expect.objectContaining({ activeProviderCount: 4 }));
  });

  it("counts the providers open at the closing height, keeping ones deleted only later", async () => {
    const { writer, tx, conditions } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }), providerCounts: [4, 5] });

    await writer.write(tx, [block(101, "2026-08-14T00:00:01Z")], []);

    const [dayClose] = conditions.filter(condition => condition.table === Providers).map(condition => renderSql(condition.where).sql);
    expect(dayClose).toMatch(/created_height" <= \$\d/);
    expect(dayClose).toMatch(/deleted_height" is null or .*deleted_height" > \$\d/);
  });

  it("does nothing beyond locking when every block is at or below the watermark", async () => {
    const { writer, tx, inserts, updates, dayCloseUsd, expiries } = setup({ stateRow: stateRow({ lastAggregatedHeight: 200 }) });

    await writer.write(tx, [block(101, "2026-08-14T10:00:00Z")], [delta(101, { activeLeaseDelta: 1 })]);

    expect(rowsFor(inserts, NetworkRollups)).toEqual([]);
    expect(updates).toEqual([]);
    expect(dayCloseUsd.recompute).not.toHaveBeenCalled();
    expect(expiries.takeDue).not.toHaveBeenCalled();
    expect(expiries.addLater).not.toHaveBeenCalled();
  });

  it("keeps the totals of the newest aggregated block only, for blocks older than three days", async () => {
    const { writer, tx, inserts } = setup({
      stateRow: stateRow({ lastAggregatedHeight: 100, totalTxCount: 40, totalLeaseCount: 10, activeUaktRate: decToString(decFromInt(5)) })
    });

    await writer.write(
      tx,
      [block(101, "2026-08-13T10:00:00Z", 2), block(102, "2026-08-13T10:00:06Z", 1)],
      [delta(102, { leasesCreated: 1, activeLeaseDelta: 1, cpuUnitsDelta: 500 })]
    );

    expect(rowsFor(inserts, NetworkBlockTotals)).toEqual([
      {
        height: 102,
        datetime: new Date("2026-08-13T10:00:06Z"),
        activeLeaseCount: 4,
        totalLeaseCount: 11,
        totalTxCount: 43,
        activeCpuUnits: 10500,
        activeGpuUnits: 2,
        activeMemoryBytes: 10000,
        activeEphemeralStorageBytes: 1000,
        activePersistentStorageBytes: 1000,
        totalUaktSpent: decToString(decFromInt(1010)),
        totalUusdcSpent: decToString(0n),
        totalUactSpent: decToString(0n)
      }
    ]);
  });

  it("keeps the totals of every block of the last three days as they stood after that block", async () => {
    const anHourAgo = Date.now() - 3_600_000;
    const { writer, tx, inserts } = setup({
      stateRow: stateRow({
        lastAggregatedHeight: 100,
        lastAggregatedAt: new Date(anHourAgo - 6_000),
        totalTxCount: 40,
        activeUactRate: decToString(decFromInt(7))
      })
    });

    await writer.write(tx, [block(101, new Date(anHourAgo).toISOString(), 1), block(102, new Date(anHourAgo + 6_000).toISOString(), 2)], []);

    expect(rowsFor(inserts, NetworkBlockTotals).map(row => [row.height, row.totalTxCount, row.totalUactSpent])).toEqual([
      [101, 41, decToString(decFromInt(7))],
      [102, 43, decToString(decFromInt(14))]
    ]);
  });

  it("keeps the totals of a block exactly three days old and not of one a moment older", async () => {
    const threeDaysMs = 3 * 24 * 3_600_000;
    const startedAt = Date.now();
    const { writer, tx, inserts } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100, lastAggregatedAt: new Date(startedAt - threeDaysMs - 12_000) }) });

    await writer.write(
      tx,
      [
        block(101, new Date(startedAt - threeDaysMs - 6_000).toISOString()),
        block(102, new Date(startedAt - threeDaysMs + 60_000).toISOString()),
        block(103, new Date(startedAt - threeDaysMs + 66_000).toISOString())
      ],
      []
    );

    expect(rowsFor(inserts, NetworkBlockTotals).map(row => row.height)).toEqual([102, 103]);
  });

  it("drops the block totals that have aged past three days when a day closes", async () => {
    const { writer, tx, deletes } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100, lastAggregatedAt: new Date("2026-08-13T23:59:55Z") }) });

    await writer.write(tx, [block(101, "2026-08-14T00:00:05Z")], []);

    expect(deletes.map(deleted => deleted.table)).toEqual([NetworkBlockTotals]);
    expect(renderSql(deletes[0].where)).toMatchObject({
      sql: '"akash"."network_block_totals"."datetime" < $1',
      params: ["2026-08-11T00:00:00.000Z"]
    });
  });

  it("drops no block totals while the day stays open", async () => {
    const { writer, tx, deletes } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }) });

    await writer.write(tx, [block(101, "2026-08-13T10:00:00Z")], []);

    expect(deletes).toEqual([]);
  });

  describe("resyncActive", () => {
    it("overwrites the active side and rebuilds the expiry schedule from the leases active at the watermark", async () => {
      const { writer, tx, updates, expiries, conditions } = setup({
        stateRow: stateRow({ lastAggregatedHeight: 300, activeUaktRate: decToString(decFromInt(13)), activeUactRate: decToString(decFromInt(-5)) }),
        activeExpiryRows: [
          expiryRow({ height: "400", leaseCount: "1", cpuUnits: "500", uactRate: "2.349334" }),
          expiryRow({
            height: "900",
            leaseCount: "2",
            cpuUnits: "100",
            gpuUnits: "1",
            memoryBytes: "64",
            ephemeralStorageBytes: "8",
            persistentStorageBytes: "4",
            uaktRate: "3",
            uusdcRate: "7"
          })
        ]
      });

      await writer.resyncActive(tx);

      expect(expiries.replaceAll).toHaveBeenCalledWith(
        tx,
        new Map([
          [400n, { ...contribution({ leaseCount: 1, cpuUnits: 500, uakt: 0 }), rateByDenom: new Map([["uact", decFromString("2.349334")]]) }],
          [
            900n,
            {
              leaseCount: 2,
              cpuUnits: 100,
              gpuUnits: 1,
              memoryBytes: 64,
              ephemeralStorageBytes: 8,
              persistentStorageBytes: 4,
              rateByDenom: new Map([
                ["uakt", decFromInt(3)],
                ["uusdc", decFromInt(7)]
              ])
            }
          ]
        ])
      );
      expect(updates).toEqual([
        {
          activeLeaseCount: 3,
          activeCpuUnits: 600,
          activeGpuUnits: 1,
          activeMemoryBytes: 64,
          activeEphemeralStorageBytes: 8,
          activePersistentStorageBytes: 4,
          activeUaktRate: decToString(decFromInt(3)),
          activeUusdcRate: decToString(decFromInt(7)),
          activeUactRate: decToString(decFromString("2.349334"))
        }
      ]);
      const leaseFilter = conditions.find(condition => condition.table === Leases);
      expect(renderSql(leaseFilter?.where).params).toEqual([300]);
    });

    it("empties the active side when no lease is active", async () => {
      const { writer, tx, updates, expiries } = setup({ stateRow: stateRow({ lastAggregatedHeight: 300 }), activeExpiryRows: [] });

      await writer.resyncActive(tx);

      expect(expiries.replaceAll).toHaveBeenCalledWith(tx, new Map());
      expect(updates[0]).toMatchObject({ activeLeaseCount: 0, activeCpuUnits: 0, activeUaktRate: decToString(0n), activeUactRate: decToString(0n) });
    });

    it("does nothing before the network state exists", async () => {
      const { writer, tx, updates, expiries } = setup({});

      await writer.resyncActive(tx);

      expect(expiries.replaceAll).not.toHaveBeenCalled();
      expect(updates).toEqual([]);
    });
  });

  describe("active provider count", () => {
    it("counts the providers once and carries the count through later batches that change no provider", async () => {
      const { writer, tx, updates, conditions } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }), providerCounts: [7, 9] });

      await writer.write(tx, [block(101, "2026-08-13T10:00:00Z")], []);
      await writer.write(tx, [block(102, "2026-08-13T10:00:06Z")], []);

      expect(providerCountQueries(conditions)).toBe(1);
      expect(updates.map(update => update.activeProviderCount)).toEqual([7, 7]);
    });

    it("counts again when the batch changed a provider", async () => {
      const { writer, tx, updates } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }), providerCounts: [7, 9] });

      await writer.write(tx, [block(101, "2026-08-13T10:00:00Z")], []);
      await writer.write(tx, [block(102, "2026-08-13T10:00:06Z")], [], { providersChanged: true });

      expect(updates.map(update => update.activeProviderCount)).toEqual([7, 9]);
    });

    it("counts again when the row is no longer where this process left it", async () => {
      const { writer, tx, updates } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }), providerCounts: [7, 9] });
      const rowBeforeTheFirstWrite = stateRow({ lastAggregatedHeight: 100 });

      await writer.write(tx, [block(101, "2026-08-13T10:00:00Z")], []);
      const { tx: rolledBackTx, updates: retriedUpdates } = setup({ stateRow: rowBeforeTheFirstWrite, providerCounts: [8] });
      await writer.write(rolledBackTx, [block(101, "2026-08-13T10:00:00Z")], []);

      expect(updates.map(update => update.activeProviderCount)).toEqual([7]);
      expect(retriedUpdates.map(update => update.activeProviderCount)).toEqual([8]);
    });

    it("counts again after a batch that carried a frozen count", async () => {
      const { writer, tx, updates } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }), providerCounts: [7, 9] });

      await writer.write(tx, [block(101, "2026-08-13T10:00:00Z")], []);
      await writer.write(tx, [block(102, "2026-08-13T10:00:06Z")], [], { providerCountFrozen: true });
      await writer.write(tx, [block(103, "2026-08-13T10:00:12Z")], []);

      expect(updates.map(update => update.activeProviderCount)).toEqual([7, 7, 9]);
    });

    it("counts again after the carried count was forgotten", async () => {
      const { writer, tx, updates } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }), providerCounts: [7, 9] });

      await writer.write(tx, [block(101, "2026-08-13T10:00:00Z")], []);
      writer.forgetProviderCount();
      await writer.write(tx, [block(102, "2026-08-13T10:00:06Z")], []);

      expect(updates.map(update => update.activeProviderCount)).toEqual([7, 9]);
    });

    it("stores a fresh count for a provider replay's handoff", async () => {
      const { writer, tx, updates, conditions } = setup({ stateRow: stateRow({}), providerCounts: [11] });

      await writer.refreshProviderCount(tx);

      expect(updates).toEqual([{ activeProviderCount: 11 }]);
      expect(renderSql(conditions.find(condition => condition.table === Providers)?.where).sql).toBe('"akash"."providers"."deleted_height" is null');
    });
  });

  it("locks an existing state row without trying to create it", async () => {
    const { writer, tx, inserts } = setup({ stateRow: stateRow({ lastAggregatedHeight: 100 }) });

    await writer.write(tx, [block(101, "2026-08-13T10:00:00Z")], []);

    expect(rowsFor(inserts, NetworkState)).toEqual([]);
  });

  function providerCountQueries(conditions: { table: unknown }[]) {
    return conditions.filter(condition => condition.table === Providers).length;
  }

  function renderSql(query: unknown) {
    return new PgDialect().sqlToQuery(query as SQL);
  }

  function setup(input?: {
    stateRow?: Record<string, unknown>;
    rollups?: Record<string, unknown>[];
    providerCounts?: number[];
    schedule?: Map<bigint, NetworkContribution>;
    activeExpiryRows?: Record<string, string>[];
  }) {
    const inserts: { table: unknown; rows: Record<string, unknown>[] }[] = [];
    const conditions: { table: unknown; where: unknown }[] = [];
    const updates: Record<string, unknown>[] = [];
    const deletes: { table: unknown; where: unknown }[] = [];
    const stateRows: Record<string, unknown>[] = input?.stateRow ? [input.stateRow] : [];
    const rollupRows: Record<string, unknown>[] = [...(input?.rollups ?? [])];
    const providerCounts = [...(input?.providerCounts ?? [])];

    const rowsFromTable = (table: unknown) => {
      if (table === NetworkState) {
        return stateRows;
      }
      if (table === NetworkRollups) {
        return [...rollupRows].sort((a, b) => String(b.date).localeCompare(String(a.date)));
      }
      if (table === Leases) {
        return input?.activeExpiryRows ?? [];
      }
      return [{ value: providerCounts.shift() ?? 5 }];
    };

    const selectChain = (table: unknown) => {
      const chain = {
        where: (where: unknown) => {
          conditions.push({ table, where });
          return chain;
        },
        orderBy: () => chain,
        limit: () => chain,
        groupBy: () => chain,
        for: () => chain,
        then: (resolve: (rows: unknown[]) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve(rowsFromTable(table)).then(resolve, reject)
      };
      return chain;
    };

    const tx = {
      insert: (table: unknown) => ({
        values: (rows: Record<string, unknown> | Record<string, unknown>[]) => {
          const rowArray = Array.isArray(rows) ? rows : [rows];
          inserts.push({ table, rows: rowArray });
          if (table === NetworkState && stateRows.length === 0) {
            stateRows.push({ ...emptyStateRow(), ...rowArray[0] });
          }
          if (table === NetworkRollups) {
            rollupRows.push(...rowArray);
          }
          return { onConflictDoNothing: () => Promise.resolve() };
        }
      }),
      select: () => ({ from: (table: unknown) => selectChain(table) }),
      delete: (table: unknown) => ({
        where: (where: unknown) => {
          deletes.push({ table, where });
          return Promise.resolve();
        }
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => {
          updates.push(values);
          if (table === NetworkState && stateRows.length > 0) {
            Object.assign(stateRows[0], values);
          }
          return { where: () => Promise.resolve() };
        }
      })
    };

    const dayCloseUsd = mock<DayCloseUsdService>();
    const expiries = mock<LeaseExpiryStore>();
    expiries.takeDue.mockResolvedValue(new Map(input?.schedule ?? []));
    const logger = mock<LoggerService>();
    const writer = new NetworkStatsWriter(dayCloseUsd, expiries, logger);
    return { writer, tx: tx as unknown as ChainTransaction, inserts, updates, deletes, conditions, dayCloseUsd, expiries, logger };
  }

  function block(height: number, datetime: string, transactionCount = 0) {
    return { height, datetime: new Date(datetime), transactions: Array.from({ length: transactionCount }, () => ({})) };
  }

  function delta(height: number, overrides: Partial<NetworkBlockDelta>): NetworkBlockDelta {
    return {
      height,
      leasesCreated: 0,
      activeLeaseDelta: 0,
      cpuUnitsDelta: 0,
      gpuUnitsDelta: 0,
      memoryBytesDelta: 0,
      ephemeralStorageBytesDelta: 0,
      persistentStorageBytesDelta: 0,
      rateDeltaByDenom: new Map(),
      expiryAdjustments: new Map(),
      ...overrides
    };
  }

  function expiryRow(overrides: Record<string, string>) {
    return {
      height: "0",
      leaseCount: "0",
      cpuUnits: "0",
      gpuUnits: "0",
      memoryBytes: "0",
      ephemeralStorageBytes: "0",
      persistentStorageBytes: "0",
      uaktRate: "0",
      uusdcRate: "0",
      uactRate: "0",
      ...overrides
    };
  }

  function contribution(input: { leaseCount: number; cpuUnits: number; uakt: number }): NetworkContribution {
    return {
      leaseCount: input.leaseCount,
      cpuUnits: input.cpuUnits,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0,
      rateByDenom: new Map([["uakt", decFromInt(input.uakt)]])
    };
  }

  function stateRow(overrides: Record<string, unknown>) {
    return {
      id: 1,
      lastAggregatedHeight: 100,
      lastAggregatedAt: new Date("2026-08-13T09:00:00Z"),
      activeLeaseCount: 3,
      totalLeaseCount: 10,
      totalTxCount: 40,
      activeProviderCount: 5,
      activeCpuUnits: 10000,
      activeGpuUnits: 2,
      activeMemoryBytes: 10000,
      activeEphemeralStorageBytes: 1000,
      activePersistentStorageBytes: 1000,
      totalUaktSpent: decToString(decFromInt(1000)),
      totalUusdcSpent: decToString(0n),
      totalUactSpent: decToString(0n),
      activeUaktRate: decToString(0n),
      activeUusdcRate: decToString(0n),
      activeUactRate: decToString(0n),
      ...overrides
    };
  }

  function rollupRow(overrides: Record<string, unknown>) {
    return {
      date: "2026-08-12",
      closeHeight: 90,
      closeAt: new Date("2026-08-12T23:59:00Z"),
      activeLeaseCount: 2,
      totalLeaseCount: 8,
      totalTxCount: 30,
      dailyLeaseCount: 8,
      activeProviderCount: 4,
      activeCpuUnits: 8000,
      activeGpuUnits: 1,
      activeMemoryBytes: 8000,
      activeEphemeralStorageBytes: 800,
      activePersistentStorageBytes: 800,
      totalUaktSpent: decToString(decFromInt(400)),
      totalUusdcSpent: decToString(0n),
      totalUactSpent: decToString(0n),
      dailyUaktSpent: decToString(decFromInt(400)),
      dailyUusdcSpent: decToString(0n),
      dailyUactSpent: decToString(0n),
      dailyUsdSpent: null,
      aktPriceUsed: null,
      usdComputedAt: null,
      ...overrides
    };
  }

  function emptyStateRow() {
    return {
      activeLeaseCount: 0,
      totalLeaseCount: 0,
      totalTxCount: 0,
      activeProviderCount: 0,
      activeCpuUnits: 0,
      activeGpuUnits: 0,
      activeMemoryBytes: 0,
      activeEphemeralStorageBytes: 0,
      activePersistentStorageBytes: 0,
      totalUaktSpent: "0",
      totalUusdcSpent: "0",
      totalUactSpent: "0",
      activeUaktRate: "0",
      activeUusdcRate: "0",
      activeUactRate: "0"
    };
  }

  function rowsFor(inserts: { table: unknown; rows: Record<string, unknown>[] }[], table: unknown): Record<string, unknown>[] {
    return inserts.filter(insert => insert.table === table).flatMap(insert => insert.rows);
  }
});
