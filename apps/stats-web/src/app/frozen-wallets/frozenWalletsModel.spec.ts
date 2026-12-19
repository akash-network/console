import { describe, expect, it } from "bun:test";

import { FROZEN_WALLETS_HERO_METRICS, toFrozenWalletsBreakdownCards, toFrozenWalletsSummaryCards } from "./frozenWalletsModel";

import type { FrozenWalletsDashboardData, FrozenWalletsPeriodData } from "@/types";

describe("frozenWalletsModel", () => {
  describe("FROZEN_WALLETS_HERO_METRICS", () => {
    it("charts the wallet count, the frozen AKT and its two largest parts, keyed by their graph series", () => {
      expect(FROZEN_WALLETS_HERO_METRICS.map(({ key, label, graphPath, latestPointLabel }) => ({ key, label, graphPath, latestPointLabel }))).toEqual([
        { key: "frozenWalletCount", label: "Frozen wallets", graphPath: "/frozen-wallets-graph/wallets", latestPointLabel: "NOW" },
        { key: "frozenUakt", label: "AKT frozen", graphPath: "/frozen-wallets-graph/akt-frozen", latestPointLabel: "NOW" },
        { key: "frozenUnbondingUakt", label: "AKT unbonding", graphPath: "/frozen-wallets-graph/akt-unbonding", latestPointLabel: "NOW" },
        { key: "frozenHeldUakt", label: "AKT held", graphPath: "/frozen-wallets-graph/akt-held", latestPointLabel: "NOW" }
      ]);
    });

    it("scales and formats AKT amounts from uakt and wallet counts as they are", () => {
      const [wallets, frozenAkt] = FROZEN_WALLETS_HERO_METRICS;

      expect(wallets.scale(5750)).toBe(5750);
      expect(wallets.formatValue(5750)).toBe("5,750");
      expect(frozenAkt.scale(3_243_559_069_305)).toBeCloseTo(3_243_559.069305);
      expect(frozenAkt.formatValue(3_243_559.07)).toBe("3.24M AKT");
      expect(frozenAkt.formatAxisValue(3_243_559.07)).toBe("3.24M");
    });

    it("describes every charted metric", () => {
      expect(FROZEN_WALLETS_HERO_METRICS.every(metric => metric.description.length > 0)).toBe(true);
    });
  });

  describe(toFrozenWalletsSummaryCards.name, () => {
    it("shows the frozen wallets, who froze them and the frozen AKT with its USD value", () => {
      const cards = toFrozenWalletsSummaryCards(frozenWallets(), 0.5);

      expect(cards.map(({ label, value, unit, detail, graphPath }) => ({ label, value, unit, detail, graphPath }))).toEqual([
        { label: "Frozen wallets", value: "5,762", unit: undefined, detail: "+12 since yesterday", graphPath: "/frozen-wallets-graph/wallets" },
        {
          label: "Frozen by upgrade",
          value: "5,749",
          unit: undefined,
          detail: "No change since yesterday",
          graphPath: "/frozen-wallets-graph/wallets-frozen-by-upgrade"
        },
        { label: "Frozen by owner", value: "13", unit: undefined, detail: "+12 since yesterday", graphPath: "/frozen-wallets-graph/wallets-frozen-by-owner" },
        { label: "AKT frozen", value: "3.24M", unit: "AKT", detail: "$1.62M", graphPath: "/frozen-wallets-graph/akt-frozen" }
      ]);
    });

    it("compares each value with the one of the day before", () => {
      const cards = toFrozenWalletsSummaryCards(
        frozenWallets({ compare: { walletCount: 5000, upgradeFrozenWalletCount: 4990, ownerFrozenWalletCount: 10, totalUakt: 4_000_000_000_000 } }),
        0.5
      );

      expect(cards.map(card => card.diffPercent)).toEqual([0.1524, 0.1521, 0.3, -0.1891]);
    });

    it.each([
      [5762, "No change since yesterday"],
      [5761, "+1 since yesterday"],
      [7000, "−1,238 since yesterday"]
    ])("describes the wallet change from %i wallets the day before as %s", (previousWalletCount, detail) => {
      const [wallets] = toFrozenWalletsSummaryCards(frozenWallets({ compare: { walletCount: previousWalletCount } }), 0.5);

      expect(wallets.detail).toBe(detail);
    });

    it("shows no comparison on the first day that has figures", () => {
      const cards = toFrozenWalletsSummaryCards({ now: period(), compare: null }, 0.5);

      expect(cards.map(({ value, detail, diffPercent }) => ({ value, detail, diffPercent }))).toEqual([
        { value: "5,762", detail: undefined, diffPercent: undefined },
        { value: "5,749", detail: undefined, diffPercent: undefined },
        { value: "13", detail: undefined, diffPercent: undefined },
        { value: "3.24M", detail: "$1.62M", diffPercent: undefined }
      ]);
    });

    it("leaves the USD value out while the AKT price is unknown", () => {
      const frozenAkt = toFrozenWalletsSummaryCards(frozenWallets(), 0).at(-1)!;

      expect(frozenAkt.detail).toBeUndefined();
    });

    it.each([
      ["before the figures load", undefined],
      ["before the first snapshot is stored", { now: null, compare: null }]
    ])("shows placeholders and keeps the graph links %s", (_, data) => {
      const cards = toFrozenWalletsSummaryCards(data, 0.5);

      expect(cards.map(({ value, detail, diffPercent }) => ({ value, detail, diffPercent }))).toEqual(
        Array(4).fill({ value: "—", detail: undefined, diffPercent: undefined })
      );
      expect(cards.map(card => card.graphPath)).toEqual([
        "/frozen-wallets-graph/wallets",
        "/frozen-wallets-graph/wallets-frozen-by-upgrade",
        "/frozen-wallets-graph/wallets-frozen-by-owner",
        "/frozen-wallets-graph/akt-frozen"
      ]);
    });

    it("explains every card", () => {
      expect(toFrozenWalletsSummaryCards(frozenWallets(), 0.5).map(card => card.tooltip)).toEqual([
        "Wallets frozen through the hold module, by their owner or by a network upgrade. A freeze is permanent: the wallet can never send AKT again, and transfers to it are rejected.",
        "Wallets exposed by an earlier compromise that a network upgrade froze, with no transaction from their owner",
        "Wallets whose owner sent the transaction that freezes them. It can't be undone.",
        "Everything frozen wallets own: unbonding, held by the hold module, liquid and staked. Held AKT, and unbonding AKT once it unlocks, is meant to go back to owners through a claim a future governance proposal will set up. Liquid and staked AKT stays locked."
      ]);
    });
  });

  describe(toFrozenWalletsBreakdownCards.name, () => {
    it("shows where the frozen AKT sits and each part's share of it", () => {
      const cards = toFrozenWalletsBreakdownCards(frozenWallets());

      expect(cards.map(({ label, value, unit, detail, graphPath }) => ({ label, value, unit, detail, graphPath }))).toEqual([
        { label: "Unbonding", value: "2.90M", unit: "AKT", detail: "89.4% of frozen AKT", graphPath: "/frozen-wallets-graph/akt-unbonding" },
        { label: "Held by the hold module", value: "343.6K", unit: "AKT", detail: "10.6% of frozen AKT", graphPath: "/frozen-wallets-graph/akt-held" },
        { label: "Liquid", value: "50", unit: "AKT", detail: "0.0% of frozen AKT", graphPath: "/frozen-wallets-graph/akt-liquid" },
        { label: "Staked", value: "10", unit: "AKT", detail: "0.0% of frozen AKT", graphPath: "/frozen-wallets-graph/akt-staked" }
      ]);
    });

    it("leaves the shares out while no AKT is frozen", () => {
      const cards = toFrozenWalletsBreakdownCards({
        now: period({ totalUakt: 0, unbondingUakt: 0, heldUakt: 0, liquidUakt: 0, stakedUakt: 0 }),
        compare: null
      });

      expect(cards.map(({ value, detail }) => ({ value, detail }))).toEqual(Array(4).fill({ value: "0", detail: undefined }));
    });

    it.each([
      ["before the figures load", undefined],
      ["before the first snapshot is stored", { now: null, compare: null }]
    ])("shows placeholders and keeps the graph links %s", (_, data) => {
      const cards = toFrozenWalletsBreakdownCards(data);

      expect(cards.map(({ value, detail }) => ({ value, detail }))).toEqual(Array(4).fill({ value: "—", detail: undefined }));
      expect(cards.map(card => card.graphPath)).toEqual([
        "/frozen-wallets-graph/akt-unbonding",
        "/frozen-wallets-graph/akt-held",
        "/frozen-wallets-graph/akt-liquid",
        "/frozen-wallets-graph/akt-staked"
      ]);
    });

    it("explains every card", () => {
      expect(toFrozenWalletsBreakdownCards(frozenWallets()).map(card => card.tooltip)).toEqual([
        "AKT frozen wallets are unbonding. Once it unlocks, the hold module takes it and keeps it for a future claim.",
        "Staking rewards and unbonded AKT the hold module keeps for frozen wallets. A future governance proposal is meant to set up a claim that returns it to owners. No claim exists yet.",
        "AKT in the balances of frozen wallets. It can never be sent, and the planned claim only covers held AKT.",
        "AKT frozen wallets still have delegated to validators. They can't undelegate it, and its rewards go to the hold module."
      ]);
    });
  });
});

function period(overrides: Partial<FrozenWalletsPeriodData> = {}): FrozenWalletsPeriodData {
  return {
    date: "2026-12-10T08:51:09.000Z",
    walletCount: 5762,
    upgradeFrozenWalletCount: 5749,
    ownerFrozenWalletCount: 13,
    totalUakt: 3_243_619_069_305,
    unbondingUakt: 2_900_000_000_000,
    heldUakt: 343_559_069_305,
    liquidUakt: 50_000_000,
    stakedUakt: 10_000_000,
    ...overrides
  };
}

function frozenWallets(overrides: { now?: Partial<FrozenWalletsPeriodData>; compare?: Partial<FrozenWalletsPeriodData> } = {}): FrozenWalletsDashboardData {
  return {
    now: period(overrides.now),
    compare: period({ date: "2026-12-09T23:51:07.000Z", walletCount: 5750, ownerFrozenWalletCount: 1, ...overrides.compare })
  };
}
