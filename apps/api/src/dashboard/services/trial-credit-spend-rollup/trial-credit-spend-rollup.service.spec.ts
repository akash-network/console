import type { AkashBlock as Block } from "@akashnetwork/database/dbSchemas/akash";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { CreateLogger } from "@src/core";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type { StatsRepository } from "@src/dashboard/repositories/stats";
import type { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { ConsoleTrialCreditSpendService } from "@src/dashboard/services/console-trial-credit-spend/console-trial-credit-spend.service";
import { TrialCreditSpendOfDayService } from "@src/dashboard/services/trial-credit-spend-of-day/trial-credit-spend-of-day.service";
import type { LeaseRepository, OwnerSpend } from "@src/deployment/repositories/lease/lease.repository";
import type { CompletedDay, DayRepository } from "@src/gpu/repositories/day.repository";
import { TrialCreditSpendRollupService } from "./trial-credit-spend-rollup.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const DEC_2 = aDay("2026-12-02", { firstBlockHeight: 2000, lastBlockHeight: 2999, aktPrice: 0.5 });
const DEC_3 = aDay("2026-12-03", { firstBlockHeight: 3000, lastBlockHeight: 3999, aktPrice: 0.4 });

describe(TrialCreditSpendRollupService.name, () => {
  describe("rollUp", () => {
    it("stores what wallets on a trial spent on each completed day after the last stored one", async () => {
      const trialing = createUserWallet({ isTrialing: true });
      const { service, trialCreditSpendDayRepository, dayRepository } = setup({
        latestStoredDate: "2026-12-01",
        days: [DEC_2, DEC_3],
        wallets: [trialing],
        spendByDay: {
          "2026-12-02": [{ owner: trialing.address as string, uusdSpent: 1_500_000 }],
          "2026-12-03": [{ owner: trialing.address as string, uusdSpent: 250_000 }]
        }
      });

      const result = await service.rollUp();

      expect(dayRepository.findCompletedDaysAfter).toHaveBeenCalledWith(new Date("2026-12-01T00:00:00.000Z"), 90);
      expect(trialCreditSpendDayRepository.upsert.mock.calls.map(([day]) => day)).toEqual([
        { network: "mainnet", date: "2026-12-02", uusdSpent: 1_500_000 },
        { network: "mainnet", date: "2026-12-03", uusdSpent: 250_000 }
      ]);
      expect(result).toEqual({ dayCount: 2 });
    });

    it("prices each day's leases over that day's blocks at that day's AKT price", async () => {
      const { service, leaseRepository } = setup({ latestStoredDate: "2026-12-01", days: [DEC_2, DEC_3] });

      await service.rollUp();

      expect(leaseRepository.sumSpendByOwnerBetweenHeights.mock.calls.map(([range]) => range)).toEqual([
        { firstHeight: 2000, lastHeight: 2999, aktPrice: 0.5 },
        { firstHeight: 3000, lastHeight: 3999, aktPrice: 0.4 }
      ]);
    });

    it("prices AKT leases at zero on a day that has no AKT price", async () => {
      const { service, leaseRepository } = setup({ latestStoredDate: "2026-12-01", days: [{ ...DEC_2, aktPrice: null }] });

      await service.rollUp();

      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenCalledWith({ firstHeight: 2000, lastHeight: 2999, aktPrice: 0 });
    });

    it("leaves out the spend of wallets that are not on a trial", async () => {
      const trialing = createUserWallet({ isTrialing: true });
      const paying = createUserWallet({ isTrialing: false, trialEndedAt: null });
      const selfCustodyOwner = createAkashAddress();
      const { service, trialCreditSpendDayRepository } = setup({
        latestStoredDate: "2026-12-01",
        days: [DEC_2],
        wallets: [trialing, paying],
        spendByDay: {
          "2026-12-02": [
            { owner: trialing.address as string, uusdSpent: 40 },
            { owner: paying.address as string, uusdSpent: 900 },
            { owner: selfCustodyOwner, uusdSpent: 7000 }
          ]
        }
      });

      await service.rollUp();

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-12-02", uusdSpent: 40 });
    });

    it("counts the whole day of a wallet whose trial ended on a later day", async () => {
      const endedNextMidnight = createUserWallet({ isTrialing: false, trialEndedAt: new Date("2026-12-03T00:00:00.000Z") });
      const endedLater = createUserWallet({ isTrialing: false, trialEndedAt: new Date("2026-12-09T10:00:00.000Z") });
      const { service, trialCreditSpendDayRepository } = setup({
        latestStoredDate: "2026-12-01",
        days: [DEC_2],
        wallets: [endedNextMidnight, endedLater],
        firstHeightSince: DEC_3.firstBlockHeight,
        spendByDay: {
          "2026-12-02": [
            { owner: endedNextMidnight.address as string, uusdSpent: 10 },
            { owner: endedLater.address as string, uusdSpent: 5 }
          ]
        }
      });

      await service.rollUp();

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-12-02", uusdSpent: 15 });
    });

    it("counts a wallet whose trial ended during the day up to the block before the first one after its end", async () => {
      const trialEndedAt = new Date("2026-12-02T15:00:00.000Z");
      const endedThatDay = createUserWallet({ isTrialing: false, trialEndedAt });
      const owner = endedThatDay.address as string;
      const { service, trialCreditSpendDayRepository, statsRepository, leaseRepository } = setup({
        latestStoredDate: "2026-12-01",
        days: [DEC_2],
        wallets: [endedThatDay],
        firstHeightSince: 2600,
        spendByDay: { "2026-12-02": [{ owner, uusdSpent: 900 }] },
        spendsUpTo: [{ owner, lastHeight: 2599, uusdSpent: 6 }]
      });

      await service.rollUp();

      expect(statsRepository.findFirstBlockSince).toHaveBeenCalledWith(trialEndedAt);
      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenLastCalledWith({ firstHeight: 2000, lastHeight: 2599, aktPrice: 0.5, owner });
      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-12-02", uusdSpent: 6 });
    });

    it("counts nothing for a wallet whose trial ended at midnight, before the first block of the day", async () => {
      const endedAtMidnight = createUserWallet({ isTrialing: false, trialEndedAt: new Date("2026-12-02T00:00:00.000Z") });
      const owner = endedAtMidnight.address as string;
      const { service, trialCreditSpendDayRepository } = setup({
        latestStoredDate: "2026-12-01",
        days: [DEC_2],
        wallets: [endedAtMidnight],
        firstHeightSince: 2000,
        spendByDay: { "2026-12-02": [{ owner, uusdSpent: 900 }] }
      });

      await service.rollUp();

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-12-02", uusdSpent: 0 });
    });

    it("counts the whole day of a wallet whose trial ended after the last block of the day", async () => {
      const endedAfterLastBlock = createUserWallet({ isTrialing: false, trialEndedAt: new Date("2026-12-02T23:59:59.999Z") });
      const owner = endedAfterLastBlock.address as string;
      const { service, trialCreditSpendDayRepository } = setup({
        latestStoredDate: "2026-12-01",
        days: [DEC_2],
        wallets: [endedAfterLastBlock],
        firstHeightSince: 3000,
        spendByDay: { "2026-12-02": [{ owner, uusdSpent: 900 }] }
      });

      await service.rollUp();

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-12-02", uusdSpent: 900 });
    });

    it("counts the whole day of a wallet whose trial ended after the last indexed block", async () => {
      const endedAfterIndex = createUserWallet({ isTrialing: false, trialEndedAt: new Date("2026-12-02T23:59:59.999Z") });
      const owner = endedAfterIndex.address as string;
      const { service, trialCreditSpendDayRepository } = setup({
        latestStoredDate: "2026-12-01",
        days: [DEC_2],
        wallets: [endedAfterIndex],
        spendByDay: { "2026-12-02": [{ owner, uusdSpent: 900 }] }
      });

      await service.rollUp();

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-12-02", uusdSpent: 900 });
    });

    it("leaves out a wallet whose trial ended before the day began", async () => {
      const endedTheDayBefore = createUserWallet({ isTrialing: false, trialEndedAt: new Date("2026-12-01T23:59:59.999Z") });
      const { service, trialCreditSpendDayRepository } = setup({
        latestStoredDate: "2026-12-01",
        days: [DEC_2],
        wallets: [endedTheDayBefore],
        spendByDay: { "2026-12-02": [{ owner: endedTheDayBefore.address as string, uusdSpent: 10 }] }
      });

      await service.rollUp();

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-12-02", uusdSpent: 0 });
    });

    it("looks wallets up a thousand owners at a time", async () => {
      const owners = Array.from({ length: 1001 }, () => createAkashAddress());
      const { service, userWalletRepository } = setup({
        latestStoredDate: "2026-12-01",
        days: [DEC_2],
        spendByDay: { "2026-12-02": owners.map(owner => ({ owner, uusdSpent: 1 })) }
      });

      await service.rollUp();

      expect(userWalletRepository.findByAddresses.mock.calls.map(([addresses]) => addresses)).toEqual([owners.slice(0, 1000), owners.slice(1000)]);
    });

    it("starts from the latest completed day when nothing is stored yet", async () => {
      const { service, trialCreditSpendDayRepository, dayRepository } = setup({ latestCompletedDay: DEC_3 });

      const result = await service.rollUp();

      expect(dayRepository.findCompletedDaysAfter).not.toHaveBeenCalled();
      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-12-03", uusdSpent: 0 });
      expect(result).toEqual({ dayCount: 1 });
    });

    it("stores nothing when the chain has no completed day", async () => {
      const { service, trialCreditSpendDayRepository } = setup({});

      const result = await service.rollUp();

      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
      expect(result).toEqual({ dayCount: 0 });
    });

    it("files the days under the network it runs on", async () => {
      const { service, trialCreditSpendDayRepository } = setup({ network: "sandbox", latestStoredDate: "2026-12-01", days: [DEC_2] });

      await service.rollUp();

      expect(trialCreditSpendDayRepository.findLatestDate).toHaveBeenCalledWith("sandbox");
      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "sandbox", date: "2026-12-02", uusdSpent: 0 });
    });

    it("computes and logs without storing on a dry run", async () => {
      const trialing = createUserWallet({ isTrialing: true });
      const { service, trialCreditSpendDayRepository, logger } = setup({
        latestStoredDate: "2026-12-01",
        days: [DEC_2],
        wallets: [trialing],
        spendByDay: { "2026-12-02": [{ owner: trialing.address as string, uusdSpent: 40 }] }
      });

      await service.rollUp({ dryRun: true });

      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "TRIAL_CREDIT_SPEND_ROLLED_UP", network: "mainnet", date: "2026-12-02", uusdSpent: 40, dryRun: true });
    });

    it("logs each stored day", async () => {
      const { service, logger } = setup({ latestStoredDate: "2026-12-01", days: [DEC_2] });

      await service.rollUp();

      expect(logger.info).toHaveBeenCalledWith({ event: "TRIAL_CREDIT_SPEND_ROLLED_UP", network: "mainnet", date: "2026-12-02", uusdSpent: 0, dryRun: false });
    });
  });

  function setup(input: {
    network?: "mainnet" | "sandbox" | "testnet";
    latestStoredDate?: string;
    latestCompletedDay?: CompletedDay;
    days?: CompletedDay[];
    wallets?: ReturnType<typeof createUserWallet>[];
    spendByDay?: Record<string, OwnerSpend[]>;
    spendsUpTo?: (OwnerSpend & { lastHeight: number })[];
    firstHeightSince?: number;
  }) {
    const dayRepository = mock<DayRepository>();
    const leaseRepository = mock<LeaseRepository>();
    const userWalletRepository = mock<UserWalletRepository>();
    const statsRepository = mock<StatsRepository>();
    const trialCreditSpendDayRepository = mock<TrialCreditSpendDayRepository>();
    const coreConfig = mock<CoreConfigService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const days = input.days ?? [];

    coreConfig.get.mockReturnValue(input.network ?? "mainnet");
    trialCreditSpendDayRepository.findLatestDate.mockResolvedValue(input.latestStoredDate);
    dayRepository.findCompletedDaysAfter.mockResolvedValue(days);
    dayRepository.findLatestCompletedDay.mockResolvedValue(input.latestCompletedDay);
    statsRepository.findFirstBlockSince.mockResolvedValue(input.firstHeightSince === undefined ? null : mock<Block>({ height: input.firstHeightSince }));
    leaseRepository.sumSpendByOwnerBetweenHeights.mockImplementation(async ({ firstHeight, lastHeight, owner }) => {
      if (owner)
        return (input.spendsUpTo ?? [])
          .filter(spend => spend.owner === owner && spend.lastHeight === lastHeight)
          .map(({ uusdSpent }) => ({ owner, uusdSpent }));

      const day = [...days, input.latestCompletedDay].find(candidate => candidate?.firstBlockHeight === firstHeight);
      return (day && input.spendByDay?.[day.date.toISOString().slice(0, 10)]) || [];
    });
    userWalletRepository.unscoped.mockReturnValue(userWalletRepository);
    userWalletRepository.findByAddresses.mockImplementation(async addresses =>
      (input.wallets ?? []).filter(wallet => addresses.includes(wallet.address as string))
    );

    const service = new TrialCreditSpendRollupService(
      dayRepository,
      new ConsoleTrialCreditSpendService(new TrialCreditSpendOfDayService(leaseRepository), userWalletRepository, statsRepository),
      trialCreditSpendDayRepository,
      coreConfig,
      createLogger
    );

    return { service, dayRepository, leaseRepository, userWalletRepository, statsRepository, trialCreditSpendDayRepository, logger };
  }
});

function aDay(date: string, heights: Pick<CompletedDay, "firstBlockHeight" | "lastBlockHeight" | "aktPrice">): CompletedDay {
  return { date: new Date(`${date}T00:00:00.000Z`), ...heights };
}
