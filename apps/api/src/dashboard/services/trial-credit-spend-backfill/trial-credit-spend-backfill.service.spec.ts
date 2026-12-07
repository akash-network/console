import { MsgGrant } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";
import { addDays } from "date-fns";

import type { CreateLogger } from "@src/core";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type { GrantMessage, GrantMessageRepository } from "@src/dashboard/repositories/grant-message/grant-message.repository";
import type { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { TrialCreditSpendOfDayService } from "@src/dashboard/services/trial-credit-spend-of-day/trial-credit-spend-of-day.service";
import type { LeaseRepository, OwnerSpend } from "@src/deployment/repositories/lease/lease.repository";
import type { CompletedDay, DayRepository } from "@src/gpu/repositories/day.repository";
import { TrialCreditSpendBackfillService } from "./trial-credit-spend-backfill.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

const GRANTER = createAkashAddress();
const FROM = new Date("2026-03-02T00:00:00.000Z");
const MAR_2 = aDay("2026-03-02", { firstBlockHeight: 2000, lastBlockHeight: 2999, aktPrice: 0.5 });
const MAR_3 = aDay("2026-03-03", { firstBlockHeight: 3000, lastBlockHeight: 3999, aktPrice: 0.4 });

describe(TrialCreditSpendBackfillService.name, () => {
  describe("backfill", () => {
    it("stores what wallets the granter put on a trial spent on each completed day in the range", async () => {
      const trialing = createAkashAddress();
      const { service, trialCreditSpendDayRepository, dayRepository } = setup({
        days: [MAR_2, MAR_3],
        grantMessages: [trialGrantMessage({ grantee: trialing, height: 1500 })],
        spendByDay: {
          "2026-03-02": [{ owner: trialing, uusdSpent: 1_500_000 }],
          "2026-03-03": [{ owner: trialing, uusdSpent: 250_000 }]
        }
      });
      const to = new Date("2026-03-03T00:00:00.000Z");

      const result = await service.backfill({ granter: GRANTER, from: FROM, to });

      expect(dayRepository.findCompletedDaysBetween).toHaveBeenCalledWith(FROM, to);
      expect(trialCreditSpendDayRepository.upsert.mock.calls.map(([day]) => day)).toEqual([
        { network: "mainnet", date: "2026-03-02", uusdSpent: 1_500_000 },
        { network: "mainnet", date: "2026-03-03", uusdSpent: 250_000 }
      ]);
      expect(result).toEqual({ dayCount: 2 });
    });

    it("adds up the spend of every wallet on its trial and leaves out wallets that never had a grant", async () => {
      const [firstTrialing, secondTrialing, selfCustodyOwner] = [createAkashAddress(), createAkashAddress(), createAkashAddress()];
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2],
        grantMessages: [trialGrantMessage({ grantee: firstTrialing, height: 1500 }), trialGrantMessage({ grantee: secondTrialing, height: 2400 })],
        spendByDay: {
          "2026-03-02": [
            { owner: firstTrialing, uusdSpent: 40 },
            { owner: secondTrialing, uusdSpent: 2 },
            { owner: selfCustodyOwner, uusdSpent: 7000 }
          ]
        }
      });

      await service.backfill({ granter: GRANTER, from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-03-02", uusdSpent: 42 });
    });

    it("leaves out a wallet whose grants came from another granter", async () => {
      const grantee = createAkashAddress();
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2],
        grantMessages: [
          trialGrantMessage({ grantee: createAkashAddress(), height: 1400 }),
          trialGrantMessage({ grantee, height: 1500, granter: createAkashAddress() })
        ],
        spendByDay: { "2026-03-02": [{ owner: grantee, uusdSpent: 900 }] }
      });

      await service.backfill({ granter: GRANTER, from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-03-02", uusdSpent: 0 });
    });

    it("counts a wallet up to the block before its first paid grant and leaves it out afterwards", async () => {
      const converted = createAkashAddress();
      const { service, trialCreditSpendDayRepository, leaseRepository } = setup({
        days: [MAR_2, MAR_3],
        grantMessages: [trialGrantMessage({ grantee: converted, height: 1500 }), paidGrantMessage({ grantee: converted, height: 2500 })],
        spendByDay: {
          "2026-03-02": [{ owner: converted, uusdSpent: 30 }],
          "2026-03-03": [{ owner: converted, uusdSpent: 800 }]
        },
        spendsUpTo: [{ owner: converted, lastHeight: 2499, uusdSpent: 12 }]
      });

      await service.backfill({ granter: GRANTER, from: FROM });

      expect(trialCreditSpendDayRepository.upsert.mock.calls.map(([day]) => day.uusdSpent)).toEqual([12, 0]);
      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenCalledWith({ firstHeight: 2000, lastHeight: 2499, aktPrice: 0.5, owner: converted });
    });

    it("leaves out a wallet on the days before its trial started", async () => {
      const lateStarter = createAkashAddress();
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2, MAR_3],
        grantMessages: [trialGrantMessage({ grantee: lateStarter, height: 3000 })],
        spendByDay: {
          "2026-03-02": [{ owner: lateStarter, uusdSpent: 5 }],
          "2026-03-03": [{ owner: lateStarter, uusdSpent: 9 }]
        }
      });

      await service.backfill({ granter: GRANTER, from: FROM });

      expect(trialCreditSpendDayRepository.upsert.mock.calls.map(([day]) => day.uusdSpent)).toEqual([0, 9]);
    });

    it("prices each day's leases over that day's blocks at that day's AKT price", async () => {
      const { service, leaseRepository } = setup({ days: [MAR_2, MAR_3], grantMessages: [trialGrantMessage({ height: 1500 })] });

      await service.backfill({ granter: GRANTER, from: FROM });

      expect(leaseRepository.sumSpendByOwnerBetweenHeights.mock.calls.map(([range]) => range)).toEqual([
        { firstHeight: 2000, lastHeight: 2999, aktPrice: 0.5 },
        { firstHeight: 3000, lastHeight: 3999, aktPrice: 0.4 }
      ]);
    });

    it("prices AKT leases at zero on a day that has no AKT price", async () => {
      const { service, leaseRepository } = setup({ days: [{ ...MAR_2, aktPrice: null }], grantMessages: [trialGrantMessage({ height: 1500 })] });

      await service.backfill({ granter: GRANTER, from: FROM });

      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenCalledWith({ firstHeight: 2000, lastHeight: 2999, aktPrice: 0 });
    });

    it("reads the grant messages 400,000 blocks at a time, from the granter's first block to the end of the last day", async () => {
      const lastDay = aDay("2026-03-02", { firstBlockHeight: 900_000, lastBlockHeight: 900_500, aktPrice: 1 });
      const { service, grantMessageRepository } = setup({ days: [lastDay], firstGranterHeight: 100, grantMessages: [trialGrantMessage({ height: 150 })] });

      await service.backfill({ granter: GRANTER, from: FROM });

      expect(grantMessageRepository.findFirstHeightOf).toHaveBeenCalledWith(GRANTER);
      expect(grantMessageRepository.findBetweenHeights.mock.calls.map(([heights]) => heights)).toEqual([
        { firstHeight: 100, lastHeight: 400_099 },
        { firstHeight: 400_100, lastHeight: 800_099 },
        { firstHeight: 800_100, lastHeight: 900_500 }
      ]);
    });

    it("reads a single block when the granter's first block is the last block of the range", async () => {
      const { service, grantMessageRepository } = setup({ days: [MAR_2], firstGranterHeight: 2999, grantMessages: [trialGrantMessage({ height: 2999 })] });

      await service.backfill({ granter: GRANTER, from: FROM });

      expect(grantMessageRepository.findBetweenHeights.mock.calls.map(([heights]) => heights)).toEqual([{ firstHeight: 2999, lastHeight: 2999 }]);
    });

    it("refuses to store anything when the granter never appears on chain", async () => {
      const { service, trialCreditSpendDayRepository, grantMessageRepository } = setup({ days: [MAR_2], firstGranterHeight: null });

      await expect(service.backfill({ granter: GRANTER, from: FROM })).rejects.toThrow(`${GRANTER} made no grant up to height 2999`);

      expect(grantMessageRepository.findBetweenHeights).not.toHaveBeenCalled();
      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
    });

    it("refuses to store anything when the granter made no grant", async () => {
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2],
        grantMessages: [trialGrantMessage({ height: 1500, granter: createAkashAddress() })]
      });

      await expect(service.backfill({ granter: GRANTER, from: FROM })).rejects.toThrow("so no wallet can be told apart as on its trial");

      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
    });

    it("stores nothing and reads no grants when the range has no completed day", async () => {
      const { service, trialCreditSpendDayRepository, grantMessageRepository, dayRepository } = setup({ days: [] });

      const result = await service.backfill({ granter: GRANTER, from: FROM });

      expect(dayRepository.findCompletedDaysBetween).toHaveBeenCalledWith(FROM, undefined);
      expect(grantMessageRepository.findFirstHeightOf).not.toHaveBeenCalled();
      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
      expect(result).toEqual({ dayCount: 0 });
    });

    it("files the days under the network it runs on", async () => {
      const { service, trialCreditSpendDayRepository } = setup({ network: "sandbox", days: [MAR_2], grantMessages: [trialGrantMessage({ height: 1500 })] });

      await service.backfill({ granter: GRANTER, from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "sandbox", date: "2026-03-02", uusdSpent: 0 });
    });

    it("computes and logs without storing on a dry run", async () => {
      const trialing = createAkashAddress();
      const { service, trialCreditSpendDayRepository, logger } = setup({
        days: [MAR_2],
        grantMessages: [trialGrantMessage({ grantee: trialing, height: 1500 })],
        spendByDay: { "2026-03-02": [{ owner: trialing, uusdSpent: 40 }] }
      });

      await service.backfill({ granter: GRANTER, from: FROM, dryRun: true });

      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "TRIAL_CREDIT_SPEND_BACKFILLED", network: "mainnet", date: "2026-03-02", uusdSpent: 40, dryRun: true });
    });

    it("logs each stored day", async () => {
      const { service, logger } = setup({ days: [MAR_2], grantMessages: [trialGrantMessage({ height: 1500 })] });

      await service.backfill({ granter: GRANTER, from: FROM });

      expect(logger.info).toHaveBeenCalledWith({ event: "TRIAL_CREDIT_SPEND_BACKFILLED", network: "mainnet", date: "2026-03-02", uusdSpent: 0, dryRun: false });
    });
  });

  function setup(input: {
    network?: "mainnet" | "sandbox" | "testnet";
    days: CompletedDay[];
    firstGranterHeight?: number | null;
    grantMessages?: GrantMessage[];
    spendByDay?: Record<string, OwnerSpend[]>;
    spendsUpTo?: (OwnerSpend & { lastHeight: number })[];
  }) {
    const dayRepository = mock<DayRepository>();
    const leaseRepository = mock<LeaseRepository>();
    const grantMessageRepository = mock<GrantMessageRepository>();
    const trialCreditSpendDayRepository = mock<TrialCreditSpendDayRepository>();
    const coreConfig = mock<CoreConfigService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    coreConfig.get.mockReturnValue(input.network ?? "mainnet");
    dayRepository.findCompletedDaysBetween.mockResolvedValue(input.days);
    grantMessageRepository.findFirstHeightOf.mockResolvedValue(input.firstGranterHeight === null ? undefined : (input.firstGranterHeight ?? 1000));
    grantMessageRepository.findBetweenHeights.mockImplementation(async ({ firstHeight, lastHeight }) =>
      (input.grantMessages ?? []).filter(message => message.height >= firstHeight && message.height <= lastHeight)
    );
    leaseRepository.sumSpendByOwnerBetweenHeights.mockImplementation(async ({ firstHeight, lastHeight, owner }) => {
      if (owner)
        return (input.spendsUpTo ?? [])
          .filter(spend => spend.owner === owner && spend.lastHeight === lastHeight)
          .map(({ uusdSpent }) => ({ owner, uusdSpent }));

      const day = input.days.find(candidate => candidate.firstBlockHeight === firstHeight);
      return (day && input.spendByDay?.[day.date.toISOString().slice(0, 10)]) || [];
    });

    const service = new TrialCreditSpendBackfillService(
      dayRepository,
      new TrialCreditSpendOfDayService(leaseRepository),
      grantMessageRepository,
      trialCreditSpendDayRepository,
      coreConfig,
      createLogger
    );

    return { service, dayRepository, leaseRepository, grantMessageRepository, trialCreditSpendDayRepository, logger };
  }
});

function aDay(date: string, heights: Pick<CompletedDay, "firstBlockHeight" | "lastBlockHeight" | "aktPrice">): CompletedDay {
  return { date: new Date(`${date}T00:00:00.000Z`), ...heights };
}

function trialGrantMessage(input: { grantee?: string; height: number; granter?: string }): GrantMessage {
  return grantMessage({ ...input, daysUntilExpiry: 30 });
}

function paidGrantMessage(input: { grantee?: string; height: number; granter?: string }): GrantMessage {
  return grantMessage({ ...input, daysUntilExpiry: 3650 });
}

function grantMessage(input: { grantee?: string; height: number; granter?: string; daysUntilExpiry: number }): GrantMessage {
  const grantedAt = new Date("2026-03-01T12:00:00.000Z");
  const data = MsgGrant.encode({
    granter: input.granter ?? GRANTER,
    grantee: input.grantee ?? createAkashAddress(),
    grant: { authorization: undefined, expiration: addDays(grantedAt, input.daysUntilExpiry) }
  }).finish();

  return { height: input.height, grantedAt, data };
}
