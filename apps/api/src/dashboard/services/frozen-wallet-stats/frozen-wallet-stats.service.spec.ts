import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import { cacheEngine } from "@src/caching/helpers";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type { FrozenWalletDayRepository, FrozenWalletDaySnapshot } from "@src/dashboard/repositories/frozen-wallet-day/frozen-wallet-day.repository";
import { FrozenWalletStatsService } from "./frozen-wallet-stats.service";

import { mockConfigService } from "@test/mocks/config-service.mock";

const DEC_9 = aDay("2026-12-09", {
  walletCount: 5750,
  ownerFrozenWalletCount: 1,
  liquidUakt: 40,
  stakedUakt: 10,
  unbondingUakt: 3000,
  heldUakt: 300,
  updatedAt: "2026-12-09T23:51:07.000Z"
});
const DEC_10 = aDay("2026-12-10", {
  walletCount: 5760,
  ownerFrozenWalletCount: 9,
  liquidUakt: 50,
  stakedUakt: 20,
  unbondingUakt: 2500,
  heldUakt: 900,
  updatedAt: "2026-12-10T23:51:04.000Z"
});
const DEC_11 = aDay("2026-12-11", {
  walletCount: 5790,
  ownerFrozenWalletCount: 40,
  liquidUakt: 60,
  stakedUakt: 30,
  unbondingUakt: 2000,
  heldUakt: 1500,
  updatedAt: "2026-12-11T08:51:09.000Z"
});

describe(FrozenWalletStatsService.name, () => {
  describe("getDashboardData", () => {
    it("returns the latest day's figures and those of the day before", async () => {
      const { service } = setup({ days: [DEC_9, DEC_10, DEC_11] });

      const data = await service.getDashboardData();

      expect(data).toEqual({
        now: {
          date: "2026-12-11T08:51:09.000Z",
          walletCount: 5790,
          ownerFrozenWalletCount: 40,
          upgradeFrozenWalletCount: 5750,
          totalUakt: 3590,
          liquidUakt: 60,
          stakedUakt: 30,
          unbondingUakt: 2000,
          heldUakt: 1500
        },
        compare: {
          date: "2026-12-10T23:51:04.000Z",
          walletCount: 5760,
          ownerFrozenWalletCount: 9,
          upgradeFrozenWalletCount: 5751,
          totalUakt: 3470,
          liquidUakt: 50,
          stakedUakt: 20,
          unbondingUakt: 2500,
          heldUakt: 900
        }
      });
    });

    it("has nothing to compare with on the first stored day", async () => {
      const { service } = setup({ days: [DEC_9] });

      const data = await service.getDashboardData();

      expect(data.now).toMatchObject({ date: "2026-12-09T23:51:07.000Z", walletCount: 5750, totalUakt: 3350 });
      expect(data.compare).toBeNull();
    });

    it("has nothing to compare with when the day before the latest one has no snapshot", async () => {
      const { service } = setup({ days: [DEC_9, DEC_11] });

      const data = await service.getDashboardData();

      expect(data.now).toMatchObject({ date: "2026-12-11T08:51:09.000Z", walletCount: 5790 });
      expect(data.compare).toBeNull();
    });

    it("returns no figures before the first snapshot", async () => {
      const { service } = setup({ days: [] });

      expect(await service.getDashboardData()).toEqual({ now: null, compare: null });
    });

    it("reads the days of the network it serves", async () => {
      const { service, frozenWalletDayRepository } = setup({ network: "sandbox", days: [DEC_9] });

      await service.getDashboardData();

      expect(frozenWalletDayRepository.findAllOf).toHaveBeenCalledExactlyOnceWith("sandbox");
    });
  });

  describe("getGraphData", () => {
    it.each([
      { dataName: "frozenWalletCount", values: [5750, 5760, 5790] },
      { dataName: "frozenByOwnerWalletCount", values: [1, 9, 40] },
      { dataName: "frozenByUpgradeWalletCount", values: [5749, 5751, 5750] },
      { dataName: "frozenUakt", values: [3350, 3470, 3590] },
      { dataName: "frozenLiquidUakt", values: [40, 50, 60] },
      { dataName: "frozenStakedUakt", values: [10, 20, 30] },
      { dataName: "frozenUnbondingUakt", values: [3000, 2500, 2000] },
      { dataName: "frozenHeldUakt", values: [300, 900, 1500] }
    ] as const)("returns $dataName for each stored day", async ({ dataName, values }) => {
      const { service } = setup({ days: [DEC_9, DEC_10, DEC_11] });

      const graph = await service.getGraphData(dataName);

      expect(graph).toEqual({
        currentValue: values[2],
        compareValue: values[1],
        snapshots: [
          { date: new Date("2026-12-09T00:00:00.000Z"), value: values[0] },
          { date: new Date("2026-12-10T00:00:00.000Z"), value: values[1] },
          { date: new Date("2026-12-11T00:00:00.000Z"), value: values[2] }
        ]
      });
    });

    it("compares the first stored day with itself", async () => {
      const { service } = setup({ days: [DEC_9] });

      const graph = await service.getGraphData("frozenWalletCount");

      expect(graph).toMatchObject({ currentValue: 5750, compareValue: 5750 });
    });

    it("returns zeros and no snapshots before the first snapshot", async () => {
      const { service } = setup({ days: [] });

      expect(await service.getGraphData("frozenUakt")).toEqual({ currentValue: 0, compareValue: 0, snapshots: [] });
    });

    it("reads the stored days once for requests made within a minute", async () => {
      const { service, frozenWalletDayRepository } = setup({ days: [DEC_9] });

      await service.getGraphData("frozenUakt");
      await service.getDashboardData();

      expect(frozenWalletDayRepository.findAllOf).toHaveBeenCalledTimes(1);
    });
  });

  function setup(input: { days: FrozenWalletDaySnapshot[]; network?: "mainnet" | "sandbox" | "testnet" }) {
    cacheEngine.clearAllKeyInCache();

    const frozenWalletDayRepository = mock<FrozenWalletDayRepository>();
    const coreConfig = mockConfigService<CoreConfigService>({ NETWORK: input.network ?? "mainnet" });

    frozenWalletDayRepository.findAllOf.mockResolvedValue(input.days);

    const service = new FrozenWalletStatsService(frozenWalletDayRepository, coreConfig);

    return { service, frozenWalletDayRepository };
  }
});

function aDay(date: string, figures: Omit<FrozenWalletDaySnapshot, "date" | "updatedAt"> & { updatedAt: string }): FrozenWalletDaySnapshot {
  return { date, ...figures, updatedAt: new Date(figures.updatedAt) };
}
