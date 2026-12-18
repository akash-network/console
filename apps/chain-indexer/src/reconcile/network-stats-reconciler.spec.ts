import { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Blocks, IndexerState, Leases, NetworkLeaseExpiries, NetworkRollups, NetworkState } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import { NetworkStatsReconciler } from "@src/reconcile/network-stats-reconciler";

describe(NetworkStatsReconciler.name, () => {
  it("returns true when the state row, expiry schedule and rollups match the recomputation from leases", async () => {
    const { service, logger } = setup({ rollups: [rollupRow({})] });

    await expect(service.reconcile()).resolves.toBe(true);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "NETWORK_RECONCILE_OK", mismatches: 0 }));
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("returns false without comparing while the akash module is under replay", async () => {
    const { service, logger } = setup({ underReplay: ["akash"] });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "NETWORK_RECONCILE_MODULE_UNDER_REPLAY", module: "akash" }));
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("counts a lease active only while it is open with a predicted close above the watermark", async () => {
    const { service, conditions } = setup({});

    await service.reconcile();

    const [rateFilter] = conditions.filter(condition => condition.table === Leases).map(condition => renderSql(condition.where));
    expect(rateFilter.sql).toMatch(/"closed_height" IS NULL AND .*"predicted_closed_height" > \$\d/);
    expect(rateFilter.params).toContain(100);
  });

  it("recomputes rates and the expiry schedule from the active leases' price and resources", async () => {
    const { service, selections } = setup({});

    await service.reconcile();

    const rendered = selections.map(fields =>
      Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value instanceof SQL ? renderSql(value).sql : (value as { name: string }).name]))
    );
    const active = '"akash"."leases"."closed_height" IS NULL AND "akash"."leases"."predicted_closed_height" > $1';
    const sum = (column: string) => `COALESCE(SUM("akash"."leases"."${column}") FILTER (WHERE ${active}), 0)`;
    const total = (column: string) => `SUM("akash"."leases"."${column}")::text`;
    const priceIn = 'COALESCE(SUM("akash"."leases"."price") FILTER (WHERE "akash"."leases"."denom" = $1), 0)::text';
    expect(rendered).toEqual([
      {
        activeLeaseCount: `COUNT(*) FILTER (WHERE ${active})`,
        totalLeaseCount: "COUNT(*)",
        activeCpuUnits: sum("cpu_units"),
        activeGpuUnits: sum("gpu_units"),
        activeMemoryBytes: sum("memory_bytes"),
        activeEphemeralStorageBytes: sum("ephemeral_storage_bytes"),
        activePersistentStorageBytes: sum("persistent_storage_bytes")
      },
      { value: "COUNT(*)" },
      { denom: "denom", rate: 'SUM("akash"."leases"."price")' },
      {
        height: '"akash"."leases"."predicted_closed_height"::text',
        leaseCount: "COUNT(*)::text",
        cpuUnits: total("cpu_units"),
        gpuUnits: total("gpu_units"),
        memoryBytes: total("memory_bytes"),
        ephemeralStorageBytes: total("ephemeral_storage_bytes"),
        persistentStorageBytes: total("persistent_storage_bytes"),
        uaktRate: priceIn,
        uusdcRate: priceIn,
        uactRate: priceIn
      },
      { closeHeight: "close_height", totalTxCount: "total_tx_count" },
      { value: 'COALESCE(SUM("cosmos"."blocks"."tx_count"), 0)' }
    ]);
    const expiryQuery = selections[3];
    expect([expiryQuery.uaktRate, expiryQuery.uusdcRate, expiryQuery.uactRate].map(field => renderSql(field).params)).toEqual([["uakt"], ["uusdc"], ["uact"]]);
  });

  it("treats differently formatted but equal numerics as matching", async () => {
    const { service } = setup({ stateRow: stateRow({ activeUaktRate: "1.500" }), rateRows: [{ denom: "uakt", rate: "1.500000000000000000" }] });

    await expect(service.reconcile()).resolves.toBe(true);
  });

  it("reports a lease count drift on the current state", async () => {
    const { service, logger } = setup({ leaseAggregates: leaseAggregates({ activeLeaseCount: 4 }) });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "NETWORK_RECONCILE_MISMATCH", scope: "network_state", field: "activeLeaseCount", expected: "4", actual: "3" })
    );
  });

  it("reports an active rate drift per denom", async () => {
    const { service, logger } = setup({
      rateRows: [
        { denom: "uakt", rate: "1.5" },
        { denom: "uact", rate: "2" }
      ]
    });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "NETWORK_RECONCILE_MISMATCH",
        scope: "network_state",
        field: "activeUactRate",
        expected: "2000000000000000000",
        actual: "0"
      })
    );
  });

  it("reports an expiry height the schedule is missing", async () => {
    const { service, logger } = setup({ expiryRows: [] });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "NETWORK_RECONCILE_MISMATCH", scope: "network_lease_expiries:150", field: "leaseCount", expected: "3", actual: "0" })
    );
  });

  it("reports a scheduled expiry that no active lease accounts for", async () => {
    const { service, logger } = setup({ expiryRows: [expiryRow({}), expiryRow({ height: "900", cpuUnits: 1 })] });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "NETWORK_RECONCILE_MISMATCH", scope: "network_lease_expiries:900", field: "cpuUnits", expected: "0", actual: "1" })
    );
  });

  it("reports a scheduled rate drift at a shared height", async () => {
    const { service, logger } = setup({ expiryRows: [expiryRow({ uaktRate: "1.4" })] });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "network_lease_expiries:150", field: "uaktRate", expected: "1500000000000000000", actual: "1400000000000000000" })
    );
  });

  it("reports a provider count drift", async () => {
    const { service, logger } = setup({ providerCount: 7 });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "NETWORK_RECONCILE_MISMATCH", field: "activeProviderCount", expected: "7", actual: "5" })
    );
  });

  it("reports a watermark lagging the sync checkpoint", async () => {
    const { service, logger } = setup({ checkpoint: 250 });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "NETWORK_RECONCILE_MISMATCH", field: "lastAggregatedHeight", expected: "250", actual: "100" })
    );
  });

  it("accepts a transaction count equal to the last day close plus the blocks since", async () => {
    const { service, conditions } = setup({
      stateRow: stateRow({ totalTxCount: 40 }),
      rollups: [rollupRow({ closeHeight: 90, totalTxCount: 25 })],
      transactionsSinceClose: 15
    });

    await expect(service.reconcile()).resolves.toBe(true);

    const [blockFilter] = conditions.filter(condition => condition.table === Blocks).map(condition => renderSql(condition.where));
    expect(blockFilter.sql).toBe('("cosmos"."blocks"."height" > $1 and "cosmos"."blocks"."height" <= $2)');
    expect(blockFilter.params).toEqual([90, 100]);
  });

  it("sums every block up to the watermark before the first day has closed", async () => {
    const { service, conditions } = setup({ stateRow: stateRow({ totalTxCount: 40 }), transactionsSinceClose: 40 });

    await expect(service.reconcile()).resolves.toBe(true);

    const [blockFilter] = conditions.filter(condition => condition.table === Blocks).map(condition => renderSql(condition.where));
    expect(blockFilter.params).toEqual([0, 100]);
  });

  it("reports a transaction count drift", async () => {
    const { service, logger } = setup({
      stateRow: stateRow({ totalTxCount: 40 }),
      rollups: [rollupRow({ closeHeight: 90, totalTxCount: 25 })],
      transactionsSinceClose: 16
    });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "NETWORK_RECONCILE_MISMATCH", scope: "network_state", field: "totalTxCount", expected: "41", actual: "40" })
    );
  });

  it("re-derives sampled rollups' lease totals at their close height", async () => {
    const { service, logger, conditions } = setup({ rollups: [rollupRow({ date: "2026-08-13", closeHeight: 90 })], rollupLeaseCount: 9 });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "NETWORK_RECONCILE_MISMATCH",
        scope: "network_rollups:2026-08-13",
        field: "totalLeaseCount",
        expected: "9",
        actual: "10"
      })
    );
    const rollupFilter = conditions.filter(condition => condition.table === Leases).map(condition => renderSql(condition.where))[2];
    expect(rollupFilter.sql).toMatch(/"created_height" <= \$\d/);
    expect(rollupFilter.params).toEqual([90]);
  });

  it("passes on an empty database with no state row", async () => {
    const { service, logger } = setup({ stateRow: null, leaseAggregates: leaseAggregates({ activeLeaseCount: 0, totalLeaseCount: 0 }) });

    await expect(service.reconcile()).resolves.toBe(true);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "NETWORK_RECONCILE_EMPTY" }));
  });

  it("fails when leases exist but the state row is missing", async () => {
    const { service, logger } = setup({ stateRow: null });

    await expect(service.reconcile()).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "NETWORK_RECONCILE_NO_STATE" }));
  });

  function renderSql(query: unknown) {
    return new PgDialect().sqlToQuery(query as SQL);
  }

  function setup(input: {
    stateRow?: Record<string, unknown> | null;
    leaseAggregates?: Record<string, unknown>;
    rateRows?: { denom: string; rate: string }[];
    groupedExpiries?: Record<string, string>[];
    expiryRows?: Record<string, unknown>[];
    providerCount?: number;
    checkpoint?: number;
    rollups?: Record<string, unknown>[];
    rollupLeaseCount?: number;
    transactionsSinceClose?: number;
    underReplay?: string[];
  }) {
    const conditions: { table: unknown; where: unknown }[] = [];

    const resolveRows = (table: unknown, groupedBy: unknown, condition: unknown): unknown[] => {
      if (table === NetworkState) {
        return input.stateRow === null ? [] : [input.stateRow ?? stateRow({})];
      }
      if (table === IndexerState && renderSql(condition).params.includes("replay:%")) {
        return (input.underReplay ?? []).map(module => ({ stream: `replay:${module}`, lastHeight: 1 }));
      }
      if (table === IndexerState) {
        return [{ stream: "sync", lastHeight: input.checkpoint ?? 100 }];
      }
      if (table === NetworkRollups) {
        return input.rollups ?? [];
      }
      if (table === Blocks) {
        return [{ value: input.transactionsSinceClose ?? 40 }];
      }
      if (table === NetworkLeaseExpiries) {
        return input.expiryRows ?? [expiryRow({})];
      }
      if (table === Leases && groupedBy === Leases.denom) {
        return input.rateRows ?? [{ denom: "uakt", rate: "1.5" }];
      }
      if (table === Leases && groupedBy === Leases.predictedClosedHeight) {
        return input.groupedExpiries ?? [groupedExpiry()];
      }
      if (table === Leases && condition !== undefined) {
        return [{ value: input.rollupLeaseCount ?? 10 }];
      }
      if (table === Leases) {
        return [input.leaseAggregates ?? leaseAggregates({})];
      }
      return [{ value: input.providerCount ?? 5 }];
    };

    const makeChain = (table: unknown) => {
      let groupedBy: unknown;
      let condition: unknown;
      const chain = {
        where: (where: unknown) => {
          condition = where;
          conditions.push({ table, where });
          return chain;
        },
        orderBy: () => chain,
        limit: () => chain,
        groupBy: (column: unknown) => {
          groupedBy = column;
          return chain;
        },
        then: (resolve: (rows: unknown[]) => unknown, reject?: (error: unknown) => unknown) =>
          Promise.resolve(resolveRows(table, groupedBy, condition)).then(resolve, reject)
      };
      return chain;
    };

    const selections: Record<string, unknown>[] = [];
    const tx = {
      select: (fields?: Record<string, unknown>) => {
        if (fields) {
          selections.push(fields);
        }
        return { from: (table: unknown) => makeChain(table) };
      }
    };
    const dbFake = { transaction: async (callback: (transaction: unknown) => unknown) => callback(tx) };

    const logger = mock<LoggerService>();
    const service = new NetworkStatsReconciler(dbFake as unknown as ChainDatabase, logger);
    return { service, logger, conditions, selections };
  }

  function stateRow(overrides: Record<string, unknown>) {
    return {
      id: 1,
      lastAggregatedHeight: 100,
      lastAggregatedAt: new Date("2026-08-13T10:00:00Z"),
      activeLeaseCount: 3,
      totalLeaseCount: 10,
      totalTxCount: 40,
      activeProviderCount: 5,
      activeCpuUnits: 10000,
      activeGpuUnits: 2,
      activeMemoryBytes: 10000,
      activeEphemeralStorageBytes: 1000,
      activePersistentStorageBytes: 1000,
      totalUaktSpent: "1000.000000000000000000",
      totalUusdcSpent: "0.000000000000000000",
      totalUactSpent: "0.000000000000000000",
      activeUaktRate: "1.500000000000000000",
      activeUusdcRate: "0.000000000000000000",
      activeUactRate: "0.000000000000000000",
      ...overrides
    };
  }

  function leaseAggregates(overrides: Record<string, unknown>) {
    return {
      activeLeaseCount: 3,
      totalLeaseCount: 10,
      activeCpuUnits: 10000,
      activeGpuUnits: 2,
      activeMemoryBytes: 10000,
      activeEphemeralStorageBytes: 1000,
      activePersistentStorageBytes: 1000,
      ...overrides
    };
  }

  function groupedExpiry() {
    return {
      height: "150",
      leaseCount: "3",
      cpuUnits: "10000",
      gpuUnits: "2",
      memoryBytes: "10000",
      ephemeralStorageBytes: "1000",
      persistentStorageBytes: "1000",
      uaktRate: "1.500000000000000000",
      uusdcRate: "0",
      uactRate: "0"
    };
  }

  function expiryRow(overrides: Record<string, unknown>) {
    return {
      height: "150",
      leaseCount: 3,
      cpuUnits: 10000,
      gpuUnits: 2,
      memoryBytes: 10000,
      ephemeralStorageBytes: 1000,
      persistentStorageBytes: 1000,
      uaktRate: "1.500000000000000000",
      uusdcRate: "0.000000000000000000",
      uactRate: "0.000000000000000000",
      ...overrides
    };
  }

  function rollupRow(overrides: Record<string, unknown>) {
    return {
      date: "2026-08-13",
      closeHeight: 90,
      closeAt: new Date("2026-08-13T23:59:00Z"),
      activeLeaseCount: 3,
      totalLeaseCount: 10,
      totalTxCount: 0,
      dailyLeaseCount: 2,
      activeProviderCount: 5,
      activeCpuUnits: 10000,
      activeGpuUnits: 2,
      activeMemoryBytes: 10000,
      activeEphemeralStorageBytes: 1000,
      activePersistentStorageBytes: 1000,
      totalUaktSpent: "1000.000000000000000000",
      totalUusdcSpent: "0.000000000000000000",
      totalUactSpent: "0.000000000000000000",
      dailyUaktSpent: "1000.000000000000000000",
      dailyUusdcSpent: "0.000000000000000000",
      dailyUactSpent: "0.000000000000000000",
      dailyUsdSpent: null,
      aktPriceUsed: null,
      usdComputedAt: null,
      ...overrides
    };
  }
});
