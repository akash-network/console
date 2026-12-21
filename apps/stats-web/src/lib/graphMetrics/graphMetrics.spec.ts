import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { GraphMetric } from "./graphMetrics";
import {
  describeLatestWindow,
  findGraphMetric,
  GRAPH_METRICS,
  graphMetricHref,
  groupGraphMetrics,
  selectEnabledGraphMetrics,
  toMetricSeries
} from "./graphMetrics";

import type { BmeDashboardData, DashboardData, FrozenWalletsDashboardData, SinkDashboardData } from "@/types";
import { BmeSnapshotsUrlParam, FrozenWalletsSnapshotsUrlParam, ProviderSnapshotsUrlParam, SinkSnapshotsUrlParam, SnapshotsUrlParam } from "@/types/snapshots";

describe("graphMetrics", () => {
  const dashboard = mock<DashboardData>({
    now: {
      dailyUUsdSpent: 8_232_000_000,
      totalUUsdSpent: 6_600_000_000_000,
      dailyUActSpent: 8_000_000_000,
      totalUActSpent: 2_820_000_000_000,
      dailyUAktSpent: 0,
      totalUAktSpent: 2_810_000_000_000,
      activeLeaseCount: 642,
      dailyLeaseCount: 1046,
      totalLeaseCount: 642_000,
      activeGPU: 184,
      activeCPU: 2_540_000,
      activeMemory: 16.1e12,
      activeStorage: 48.7e12
    },
    networkCapacity: { activeProviderCount: 51, totalGPU: 396, totalCPU: 14_390_000, totalMemory: 81.9e12, totalStorage: 612e12 }
  });
  const bme = mock<BmeDashboardData>({ now: { outstandingAct: 272_069_226_813, collateralRatio: 1.557836, vaultAkt: 680_288_111_379 } });
  const sink = mock<SinkDashboardData>({
    now: {
      mintedUakt: 1_612_541_902_979,
      dailyMintedUakt: 412_000_000_000,
      mintedTransfers: 27,
      dailyMintedTransfers: 9,
      pendingUakt: 2_500_000,
      voidedUakt: 0,
      refundPendingUakt: 1_000_000,
      refundedUakt: 750_000,
      uniqueSenders: 10
    }
  });

  it.each([
    ["graph", SnapshotsUrlParam.dailyUsdSpent, 8232, "$8,232", "$8,232"],
    ["graph", SnapshotsUrlParam.totalUSDSpent, 6_600_000, "$6,600,000", "$6.60M"],
    ["graph", SnapshotsUrlParam.dailyActSpent, 8000, "8,000 ACT", "8,000"],
    ["graph", SnapshotsUrlParam.totalACTSpent, 2_820_000, "2.82M ACT", "2.82M"],
    ["graph", SnapshotsUrlParam.dailyAktSpent, 0, "0 AKT", "0"],
    ["graph", SnapshotsUrlParam.totalAKTSpent, 2_810_000, "2.81M AKT", "2.81M"],
    ["graph", SnapshotsUrlParam.activeLeases, 642, "642", "642"],
    ["graph", SnapshotsUrlParam.dailyDeploymentCount, 1046, "1,046", "1,046"],
    ["graph", SnapshotsUrlParam.allTimeDeploymentCount, 642_000, "642,000", "642.0K"],
    ["graph", SnapshotsUrlParam.graphics, 184, "184", "184"],
    ["graph", SnapshotsUrlParam.compute, 2540, "2,540 vCPU", "2,540"],
    ["graph", SnapshotsUrlParam.memory, 16.1e12, "16.1 TB", "16.1 TB"],
    ["graph", SnapshotsUrlParam.storage, 48.7e12, "48.7 TB", "48.7 TB"],
    ["provider-graph", ProviderSnapshotsUrlParam.count, 51, "51", "51"],
    ["provider-graph", ProviderSnapshotsUrlParam.gpu, 396, "396", "396"],
    ["provider-graph", ProviderSnapshotsUrlParam.cpu, 14_390, "14,390 vCPU", "14.4K"],
    ["provider-graph", ProviderSnapshotsUrlParam.memory, 81.9e12, "81.9 TB", "81.9 TB"],
    ["provider-graph", ProviderSnapshotsUrlParam.storage, 612e12, "612 TB", "612 TB"]
  ] as const)("reads and formats the current %s value of %s", (kind, urlParam, current, formattedValue, formattedAxis) => {
    const metric = findGraphMetric(kind, urlParam)!;

    expect(metric.readCurrent({ dashboard })).toBeCloseTo(current);
    expect(metric.formatValue(current)).toBe(formattedValue);
    expect(metric.formatAxisValue(current)).toBe(formattedAxis);
  });

  it("reads nothing before the dashboard data loads", () => {
    expect(GRAPH_METRICS.filter(metric => metric.kind === "graph" || metric.kind === "provider-graph").map(metric => metric.readCurrent({}))).toEqual(
      Array(19).fill(undefined)
    );
  });

  describe("daily net spend", () => {
    it("sits right after daily spend in the Spend group", () => {
      const spendLabels = groupGraphMetrics(GRAPH_METRICS)
        .find(group => group.name === "Spend")!
        .metrics.map(metric => metric.label);

      expect(spendLabels.slice(0, 2)).toEqual(["Daily spend", "Daily net spend"]);
    });

    it("reads its series from the net of trial credits snapshot and formats it as USD", () => {
      const metric = findGraphMetric("graph", SnapshotsUrlParam.dailyNetUsdSpent)!;

      expect(metric.snapshot).toBe("dailyUUsdSpentNetOfTrialCredits");
      expect(metric.scale(2_500_000)).toBe(2.5);
      expect(metric.formatValue(8232)).toBe("$8,232");
      expect(metric.csvUnit).toBe("USD");
    });

    it("says what it leaves out", () => {
      const metric = findGraphMetric("graph", SnapshotsUrlParam.dailyNetUsdSpent)!;

      expect(metric.title).toBe("Daily net spend (USD)");
      expect(metric.description).toBe("USD paid to providers per day, net of Console free-trial credits.");
    });

    it("has no current value in the dashboard data", () => {
      expect(findGraphMetric("graph", SnapshotsUrlParam.dailyNetUsdSpent)!.readCurrent({ dashboard })).toBeUndefined();
    });

    it("keeps every completed day under its own date and adds the last 24 hours after them", () => {
      const metric = findGraphMetric("graph", SnapshotsUrlParam.dailyNetUsdSpent)!;
      const graph = {
        snapshots: [
          { date: "2026-12-02T00:00:00.000Z", value: 2_000_000 },
          { date: "2026-12-03T00:00:00.000Z", value: 3_000_000 }
        ],
        currentValue: 2_500_000,
        compareValue: 2_000_000
      };

      expect(toMetricSeries(metric, graph)).toEqual([
        { time: Date.UTC(2026, 11, 2), value: 2 },
        { time: Date.UTC(2026, 11, 3), value: 3 },
        { time: expect.any(Number), value: 2.5 }
      ]);
    });
  });

  describe(selectEnabledGraphMetrics.name, () => {
    it("leaves out the daily net spend graph while its flag is off", () => {
      const metrics = selectEnabledGraphMetrics(GRAPH_METRICS, { daily_net_spend_graph: false });

      expect(metrics).toHaveLength(GRAPH_METRICS.length - 1);
      expect(findGraphMetric("graph", SnapshotsUrlParam.dailyNetUsdSpent, metrics)).toBeUndefined();
      expect(findGraphMetric("graph", SnapshotsUrlParam.dailyUsdSpent, metrics)?.label).toBe("Daily spend");
    });

    it("keeps every graph once the flag is on", () => {
      expect(selectEnabledGraphMetrics(GRAPH_METRICS, { daily_net_spend_graph: true })).toEqual(GRAPH_METRICS);
    });
  });

  describe(toMetricSeries.name, () => {
    it("swaps the last snapshot for the current value on a graph that includes today", () => {
      const metric = findGraphMetric("graph", SnapshotsUrlParam.dailyUsdSpent)!;
      const graph = {
        snapshots: [
          { date: "2026-12-03T00:00:00.000Z", value: 3_000_000 },
          { date: "2026-12-04T04:00:00.000Z", value: 100_000 }
        ],
        currentValue: 2_500_000,
        compareValue: 3_000_000
      };

      expect(toMetricSeries(metric, graph).map(point => point.value)).toEqual([3, 2.5]);
    });
  });

  it.each([
    [SnapshotsUrlParam.dailyUsdSpent, 2_500_000, 2.5],
    [SnapshotsUrlParam.compute, 2500, 2.5],
    [SnapshotsUrlParam.activeLeases, 7, 7],
    [SnapshotsUrlParam.dailyAktSpent, 3_000_000, 3]
  ])("scales %s series values", (urlParam, raw, scaled) => {
    expect(findGraphMetric("graph", urlParam)!.scale(raw)).toBe(scaled);
  });

  describe("burn mint equilibrium", () => {
    it("reads token amounts from micro denominations", () => {
      const metric = findGraphMetric("bme-graph", BmeSnapshotsUrlParam.outstandingAct)!;

      expect(metric.readCurrent({ bme })).toBeCloseTo(272_069.226813);
      expect(metric.scale(1_000_000)).toBe(1);
      expect(metric.formatValue(272_069)).toBe("272.1K ACT");
      expect(metric.csvUnit).toBe("ACT");
    });

    it("reads the collateral ratio as it is", () => {
      const metric = findGraphMetric("bme-graph", BmeSnapshotsUrlParam.collateralRatio)!;

      expect(metric.readCurrent({ bme })).toBe(1.557836);
      expect(metric.scale(1.5)).toBe(1.5);
      expect(metric.formatValue(1.557836)).toBe("1.56");
      expect(metric.formatAxisValue(1.5)).toBe("1.50");
      expect(metric.csvUnit).toBe("ratio");
    });

    it("reads nothing before the bme data loads", () => {
      expect(findGraphMetric("bme-graph", BmeSnapshotsUrlParam.vaultAkt)!.readCurrent({})).toBeUndefined();
    });

    it("covers every bme snapshot", () => {
      expect(GRAPH_METRICS.filter(metric => metric.kind === "bme-graph").map(metric => metric.urlParam)).toEqual(
        expect.arrayContaining(Object.values(BmeSnapshotsUrlParam))
      );
    });
  });

  describe("solana migration", () => {
    it.each([
      [SinkSnapshotsUrlParam.mintedUakt, "sinkMintedUakt", 1_612_541.902979, "1.61M AKT", "AKT"],
      [SinkSnapshotsUrlParam.dailyMintedUakt, "dailySinkMintedUakt", 412_000, "412.0K AKT", "AKT"],
      [SinkSnapshotsUrlParam.mintedTransfers, "sinkMintedTransfers", 27, "27", "count"],
      [SinkSnapshotsUrlParam.dailyMintedTransfers, "dailySinkMintedTransfers", 9, "9", "count"],
      [SinkSnapshotsUrlParam.pendingUakt, "sinkPendingUakt", 2.5, "3 AKT", "AKT"],
      [SinkSnapshotsUrlParam.voidedUakt, "sinkVoidedUakt", 0, "0 AKT", "AKT"],
      [SinkSnapshotsUrlParam.refundPendingUakt, "sinkRefundPendingUakt", 1, "1 AKT", "AKT"],
      [SinkSnapshotsUrlParam.refundedUakt, "sinkRefundedUakt", 0.75, "1 AKT", "AKT"],
      [SinkSnapshotsUrlParam.uniqueSenders, "sinkUniqueSenders", 10, "10", "count"]
    ])("reads %s from the %s series and the sink totals", (urlParam, snapshot, current, formattedValue, csvUnit) => {
      const metric = findGraphMetric("solana-migration-graph", urlParam)!;

      expect(metric.snapshot).toBe(snapshot);
      expect(metric.readCurrent({ sink })).toBeCloseTo(current);
      expect(metric.formatValue(current)).toBe(formattedValue);
      expect(metric.csvUnit).toBe(csvUnit);
    });

    it("scales AKT series from uakt and leaves transfer counts as they are", () => {
      expect(findGraphMetric("solana-migration-graph", SinkSnapshotsUrlParam.mintedUakt)!.scale(1_000_000)).toBe(1);
      expect(findGraphMetric("solana-migration-graph", SinkSnapshotsUrlParam.mintedTransfers)!.scale(27)).toBe(27);
    });

    it("reads nothing before the sink totals load", () => {
      expect(GRAPH_METRICS.filter(metric => metric.kind === "solana-migration-graph").map(metric => metric.readCurrent({}))).toEqual(Array(9).fill(undefined));
    });

    it("covers every sink snapshot", () => {
      expect(GRAPH_METRICS.filter(metric => metric.kind === "solana-migration-graph").map(metric => metric.urlParam)).toEqual(
        Object.values(SinkSnapshotsUrlParam)
      );
    });
  });

  describe("frozen wallets", () => {
    const frozenWallets = mock<FrozenWalletsDashboardData>({
      now: {
        walletCount: 5750,
        upgradeFrozenWalletCount: 5749,
        ownerFrozenWalletCount: 1,
        totalUakt: 3_243_619_069_305,
        unbondingUakt: 2_900_000_000_000,
        heldUakt: 343_559_069_305,
        liquidUakt: 50_000_000,
        stakedUakt: 10_000_000
      }
    });

    it.each([
      [FrozenWalletsSnapshotsUrlParam.walletCount, "frozenWalletCount", 5750, "5,750", "count"],
      [FrozenWalletsSnapshotsUrlParam.upgradeFrozenWalletCount, "frozenByUpgradeWalletCount", 5749, "5,749", "count"],
      [FrozenWalletsSnapshotsUrlParam.ownerFrozenWalletCount, "frozenByOwnerWalletCount", 1, "1", "count"],
      [FrozenWalletsSnapshotsUrlParam.totalUakt, "frozenUakt", 3_243_619.069305, "3.24M AKT", "AKT"],
      [FrozenWalletsSnapshotsUrlParam.unbondingUakt, "frozenUnbondingUakt", 2_900_000, "2.90M AKT", "AKT"],
      [FrozenWalletsSnapshotsUrlParam.heldUakt, "frozenHeldUakt", 343_559.069305, "343.6K AKT", "AKT"],
      [FrozenWalletsSnapshotsUrlParam.liquidUakt, "frozenLiquidUakt", 50, "50 AKT", "AKT"],
      [FrozenWalletsSnapshotsUrlParam.stakedUakt, "frozenStakedUakt", 10, "10 AKT", "AKT"]
    ])("reads %s from the %s series and the frozen wallet figures", (urlParam, snapshot, current, formattedValue, csvUnit) => {
      const metric = findGraphMetric("frozen-wallets-graph", urlParam)!;

      expect(metric.snapshot).toBe(snapshot);
      expect(metric.readCurrent({ frozenWallets })).toBeCloseTo(current);
      expect(metric.formatValue(current)).toBe(formattedValue);
      expect(metric.csvUnit).toBe(csvUnit);
      expect(metric.group).toBe("Frozen wallets");
    });

    it("steps the axis of wallet counts by whole wallets and leaves AKT amounts fractional", () => {
      expect(findGraphMetric("frozen-wallets-graph", FrozenWalletsSnapshotsUrlParam.ownerFrozenWalletCount)!.hasWholeNumberAxis).toBe(true);
      expect(findGraphMetric("frozen-wallets-graph", FrozenWalletsSnapshotsUrlParam.totalUakt)!.hasWholeNumberAxis).toBeUndefined();
    });

    it("scales AKT series from uakt and leaves wallet counts as they are", () => {
      expect(findGraphMetric("frozen-wallets-graph", FrozenWalletsSnapshotsUrlParam.totalUakt)!.scale(1_000_000)).toBe(1);
      expect(findGraphMetric("frozen-wallets-graph", FrozenWalletsSnapshotsUrlParam.walletCount)!.scale(5750)).toBe(5750);
    });

    it.each([
      ["before the frozen wallet figures load", {}],
      ["before the first snapshot is stored", { frozenWallets: { now: null, compare: null } }]
    ])("reads nothing %s", (_, sources) => {
      expect(GRAPH_METRICS.filter(metric => metric.kind === "frozen-wallets-graph").map(metric => metric.readCurrent(sources))).toEqual(
        Array(8).fill(undefined)
      );
    });

    it("covers every frozen wallets snapshot", () => {
      expect(GRAPH_METRICS.filter(metric => metric.kind === "frozen-wallets-graph").map(metric => metric.urlParam)).toEqual(
        Object.values(FrozenWalletsSnapshotsUrlParam)
      );
    });
  });

  it("covers every graph and provider graph snapshot", () => {
    expect(GRAPH_METRICS.filter(metric => metric.kind === "graph")).toHaveLength(Object.values(SnapshotsUrlParam).length);
    expect(GRAPH_METRICS.filter(metric => metric.kind === "provider-graph")).toHaveLength(Object.values(ProviderSnapshotsUrlParam).length);
  });

  describe(findGraphMetric.name, () => {
    it("tells graphs of the same url apart by kind", () => {
      expect(findGraphMetric("graph", "memory")?.title).toBe("Memory under lease");
      expect(findGraphMetric("provider-graph", "memory")?.title).toBe("Memory capacity");
    });

    it("finds nothing for an unknown url", () => {
      expect(findGraphMetric("graph", "nope")).toBeUndefined();
    });
  });

  describe(describeLatestWindow.name, () => {
    const latestPoint = [{ time: Date.UTC(2026, 11, 8), value: 11_331 }];

    it.each([
      SnapshotsUrlParam.dailyUsdSpent,
      SnapshotsUrlParam.dailyNetUsdSpent,
      SnapshotsUrlParam.dailyActSpent,
      SnapshotsUrlParam.dailyAktSpent,
      SnapshotsUrlParam.dailyDeploymentCount
    ])("marks %s as covering the last 24 hours up to now", urlParam => {
      expect(describeLatestWindow(findGraphMetric("graph", urlParam)!, latestPoint)).toBe("Last 24h · live");
    });

    it.each([SinkSnapshotsUrlParam.dailyMintedUakt, SinkSnapshotsUrlParam.dailyMintedTransfers])(
      "marks the Solana migration graph %s as covering the last 24 hours up to now",
      urlParam => {
        expect(describeLatestWindow(findGraphMetric("solana-migration-graph", urlParam)!, latestPoint)).toBe("Last 24h · live");
      }
    );

    it.each([
      BmeSnapshotsUrlParam.dailyNetAktBurned,
      BmeSnapshotsUrlParam.dailyAktBurnedForAct,
      BmeSnapshotsUrlParam.dailyActMinted,
      BmeSnapshotsUrlParam.dailyActBurnedForAkt,
      BmeSnapshotsUrlParam.dailyAktReminted
    ])("marks the BME graph %s as covering the UTC day so far", urlParam => {
      expect(describeLatestWindow(findGraphMetric("bme-graph", urlParam)!, latestPoint)).toBe("Since 00:00 UTC · live");
    });

    it.each([
      ["graph", SnapshotsUrlParam.totalUSDSpent],
      ["graph", SnapshotsUrlParam.activeLeases],
      ["bme-graph", BmeSnapshotsUrlParam.netAktBurned],
      ["bme-graph", BmeSnapshotsUrlParam.collateralRatio],
      ["solana-migration-graph", SinkSnapshotsUrlParam.mintedUakt],
      ["solana-migration-graph", SinkSnapshotsUrlParam.pendingUakt]
    ] as const)("says nothing about the window of the %s %s, which is not a daily figure", (kind, urlParam) => {
      expect(describeLatestWindow(findGraphMetric(kind, urlParam)!, latestPoint)).toBeUndefined();
    });

    it.each([
      ["graph", SnapshotsUrlParam.dailyUsdSpent],
      ["graph", SnapshotsUrlParam.dailyNetUsdSpent],
      ["bme-graph", BmeSnapshotsUrlParam.dailyNetAktBurned]
    ] as const)("says nothing about the %s %s before its series loads", (kind, urlParam) => {
      expect(describeLatestWindow(findGraphMetric(kind, urlParam)!, [])).toBeUndefined();
    });
  });

  describe(graphMetricHref.name, () => {
    it("links to the graph route of its kind", () => {
      expect(graphMetricHref({ kind: "provider-graph", urlParam: "active-providers" })).toBe("/provider-graph/active-providers");
    });
  });

  describe(groupGraphMetrics.name, () => {
    it("groups metrics in the order they first appear", () => {
      const metric = (group: string, label: string) => mock<GraphMetric>({ group, label });

      expect(
        groupGraphMetrics([metric("A", "a1"), metric("B", "b1"), metric("A", "a2")]).map(({ name, metrics }) => [name, metrics.map(m => m.label)])
      ).toEqual([
        ["A", ["a1", "a2"]],
        ["B", ["b1"]]
      ]);
    });
  });
});
