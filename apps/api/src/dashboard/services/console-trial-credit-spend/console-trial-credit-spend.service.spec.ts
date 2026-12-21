import type { AkashBlock as Block } from "@akashnetwork/database/dbSchemas/akash";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { StatsRepository } from "@src/dashboard/repositories/stats";
import { TrialCreditSpendOfDayService } from "@src/dashboard/services/trial-credit-spend-of-day/trial-credit-spend-of-day.service";
import type { LeaseRepository, OwnerSpend } from "@src/deployment/repositories/lease/lease.repository";
import { ConsoleTrialCreditSpendService, type SpendWindow } from "./console-trial-credit-spend.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const LAST_24_HOURS: SpendWindow = {
  firstBlockHeight: 5001,
  lastBlockHeight: 19400,
  aktPrice: 0.6,
  startsAt: new Date("2026-12-08T18:44:00.000Z"),
  endsAt: new Date("2026-12-09T18:44:00.000Z")
};

describe(ConsoleTrialCreditSpendService.name, () => {
  describe("sum", () => {
    it("adds up the window of every wallet still on its trial, priced over the window's blocks", async () => {
      const [first, second] = [createUserWallet({ isTrialing: true }), createUserWallet({ isTrialing: true })];
      const { service, leaseRepository } = setup({
        wallets: [first, second],
        windowSpends: [
          { owner: first.address as string, uusdSpent: 40 },
          { owner: second.address as string, uusdSpent: 2 }
        ]
      });

      const uusdSpent = await service.sum(LAST_24_HOURS);

      expect(uusdSpent).toBe(42);
      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenCalledWith({ firstHeight: 5001, lastHeight: 19400, aktPrice: 0.6 });
    });

    it("leaves out wallets that never had a trial and owners that are not Console wallets", async () => {
      const paying = createUserWallet({ isTrialing: false, trialEndedAt: null });
      const { service } = setup({
        wallets: [paying],
        windowSpends: [
          { owner: paying.address as string, uusdSpent: 900 },
          { owner: createAkashAddress(), uusdSpent: 7000 }
        ]
      });

      expect(await service.sum(LAST_24_HOURS)).toBe(0);
    });

    it("leaves out a wallet whose trial ended before the window started", async () => {
      const endedBefore = createUserWallet({ isTrialing: false, trialEndedAt: new Date("2026-12-08T18:43:59.999Z") });
      const { service, statsRepository } = setup({ wallets: [endedBefore], windowSpends: [{ owner: endedBefore.address as string, uusdSpent: 10 }] });

      expect(await service.sum(LAST_24_HOURS)).toBe(0);
      expect(statsRepository.findFirstBlockSince).not.toHaveBeenCalled();
    });

    it("counts the whole window of a wallet whose trial ended after the window ends", async () => {
      const endedAfterWindow = createUserWallet({ isTrialing: false, trialEndedAt: new Date("2026-12-09T18:44:00.001Z") });
      const { service, statsRepository } = setup({
        wallets: [endedAfterWindow],
        windowSpends: [{ owner: endedAfterWindow.address as string, uusdSpent: 10 }]
      });

      expect(await service.sum(LAST_24_HOURS)).toBe(10);
      expect(statsRepository.findFirstBlockSince).not.toHaveBeenCalled();
    });

    it("leaves out the last block of the window for a wallet whose trial ended right as that block was made", async () => {
      const endedAtWindowEnd = createUserWallet({ isTrialing: false, trialEndedAt: LAST_24_HOURS.endsAt });
      const owner = endedAtWindowEnd.address as string;
      const { service, statsRepository } = setup({
        wallets: [endedAtWindowEnd],
        windowSpends: [{ owner, uusdSpent: 10 }],
        firstHeightSince: 19400,
        spendsUpTo: [{ owner, lastHeight: 19399, uusdSpent: 9 }]
      });

      expect(await service.sum(LAST_24_HOURS)).toBe(9);
      expect(statsRepository.findFirstBlockSince).toHaveBeenCalledWith(LAST_24_HOURS.endsAt);
    });

    it("counts a wallet whose trial ended inside the window up to the block before the first one after its end", async () => {
      const trialEndedAt = new Date("2026-12-09T02:00:00.000Z");
      const endedInside = createUserWallet({ isTrialing: false, trialEndedAt });
      const owner = endedInside.address as string;
      const { service, statsRepository, leaseRepository } = setup({
        wallets: [endedInside],
        windowSpends: [{ owner, uusdSpent: 900 }],
        firstHeightSince: 9000,
        spendsUpTo: [{ owner, lastHeight: 8999, uusdSpent: 6 }]
      });

      expect(await service.sum(LAST_24_HOURS)).toBe(6);
      expect(statsRepository.findFirstBlockSince).toHaveBeenCalledWith(trialEndedAt);
      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenLastCalledWith({ firstHeight: 5001, lastHeight: 8999, aktPrice: 0.6, owner });
    });

    it("looks up the cut for a wallet whose trial ended right as the window started", async () => {
      const endedAtWindowStart = createUserWallet({ isTrialing: false, trialEndedAt: LAST_24_HOURS.startsAt });
      const owner = endedAtWindowStart.address as string;
      const { service, statsRepository } = setup({
        wallets: [endedAtWindowStart],
        windowSpends: [{ owner, uusdSpent: 900 }],
        firstHeightSince: 5001
      });

      expect(await service.sum(LAST_24_HOURS)).toBe(0);
      expect(statsRepository.findFirstBlockSince).toHaveBeenCalledWith(LAST_24_HOURS.startsAt);
    });

    it("counts the whole window of a wallet whose trial ended after the last indexed block", async () => {
      const endedAfterIndex = createUserWallet({ isTrialing: false, trialEndedAt: new Date("2026-12-09T18:43:00.000Z") });
      const { service } = setup({ wallets: [endedAfterIndex], windowSpends: [{ owner: endedAfterIndex.address as string, uusdSpent: 900 }] });

      expect(await service.sum(LAST_24_HOURS)).toBe(900);
    });

    it("looks wallets up across every organization, since the figure is network-wide", async () => {
      const { service, userWalletRepository } = setup({ windowSpends: [{ owner: createAkashAddress(), uusdSpent: 1 }] });

      await service.sum(LAST_24_HOURS);

      expect(userWalletRepository.unscoped).toHaveBeenCalledWith("platform-statistics");
    });

    it("looks wallets up a thousand owners at a time", async () => {
      const owners = Array.from({ length: 1001 }, () => createAkashAddress());
      const { service, userWalletRepository } = setup({ windowSpends: owners.map(owner => ({ owner, uusdSpent: 1 })) });

      await service.sum(LAST_24_HOURS);

      expect(userWalletRepository.findByAddresses.mock.calls.map(([addresses]) => addresses)).toEqual([owners.slice(0, 1000), owners.slice(1000)]);
    });
  });

  function setup(input: {
    wallets?: ReturnType<typeof createUserWallet>[];
    windowSpends?: OwnerSpend[];
    spendsUpTo?: (OwnerSpend & { lastHeight: number })[];
    firstHeightSince?: number;
  }) {
    const leaseRepository = mock<LeaseRepository>();
    const userWalletRepository = mock<UserWalletRepository>();
    const statsRepository = mock<StatsRepository>();

    statsRepository.findFirstBlockSince.mockResolvedValue(input.firstHeightSince === undefined ? null : mock<Block>({ height: input.firstHeightSince }));
    leaseRepository.sumSpendByOwnerBetweenHeights.mockImplementation(async ({ lastHeight, owner }) => {
      if (!owner) return input.windowSpends ?? [];

      return (input.spendsUpTo ?? []).filter(spend => spend.owner === owner && spend.lastHeight === lastHeight).map(({ uusdSpent }) => ({ owner, uusdSpent }));
    });
    userWalletRepository.unscoped.mockReturnValue(userWalletRepository);
    userWalletRepository.findByAddresses.mockImplementation(async addresses =>
      (input.wallets ?? []).filter(wallet => addresses.includes(wallet.address as string))
    );

    const service = new ConsoleTrialCreditSpendService(new TrialCreditSpendOfDayService(leaseRepository), userWalletRepository, statsRepository);

    return { service, leaseRepository, userWalletRepository, statsRepository };
  }
});
