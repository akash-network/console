import { DepositAuthorization } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { MsgGrant } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";
import { addDays } from "date-fns";

import type { CreateLogger } from "@src/core";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type { GrantMessage, GrantMessageRepository } from "@src/dashboard/repositories/grant-message/grant-message.repository";
import type { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { TrialCreditSpendOfDayService } from "@src/dashboard/services/trial-credit-spend-of-day/trial-credit-spend-of-day.service";
import type { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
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

      const result = await service.backfill({ granters: [GRANTER], from: FROM, to });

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

      await service.backfill({ granters: [GRANTER], from: FROM });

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

      await service.backfill({ granters: [GRANTER], from: FROM });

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

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(trialCreditSpendDayRepository.upsert.mock.calls.map(([day]) => day.uusdSpent)).toEqual([12, 0]);
      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenCalledWith({ firstHeight: 2000, lastHeight: 2499, aktPrice: 0.5, owner: converted });
    });

    it("keeps counting a wallet whose trial limit is granted again for ten years before it deployed, and stops at the grant that changes the limit", async () => {
      const reissued = createAkashAddress();
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2, MAR_3],
        grantMessages: [
          trialGrantMessage({ grantee: reissued, height: 1500, limit: "10000000" }),
          paidGrantMessage({ grantee: reissued, height: 1510, limit: "10000000" }),
          paidGrantMessage({ grantee: reissued, height: 3000, limit: "25000000" })
        ],
        deploymentHeights: { [reissued]: [1499, 1511] },
        spendByDay: {
          "2026-03-02": [{ owner: reissued, uusdSpent: 30 }],
          "2026-03-03": [{ owner: reissued, uusdSpent: 800 }]
        }
      });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(trialCreditSpendDayRepository.upsert.mock.calls.map(([day]) => day.uusdSpent)).toEqual([30, 0]);
    });

    it.each([
      { case: "in the block of the grant before it", deploymentHeight: 1500 },
      { case: "in the block of the repeated grant", deploymentHeight: 2500 }
    ])("stops counting a wallet at a paid grant that repeats its limit once the wallet deployed $case", async ({ deploymentHeight }) => {
      const toppedUp = createAkashAddress();
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2, MAR_3],
        grantMessages: [
          trialGrantMessage({ grantee: toppedUp, height: 1500, limit: "100000000" }),
          paidGrantMessage({ grantee: toppedUp, height: 2500, limit: "100000000" })
        ],
        deploymentHeights: { [toppedUp]: [deploymentHeight] },
        spendByDay: {
          "2026-03-02": [{ owner: toppedUp, uusdSpent: 30 }],
          "2026-03-03": [{ owner: toppedUp, uusdSpent: 800 }]
        },
        spendsUpTo: [{ owner: toppedUp, lastHeight: 2499, uusdSpent: 12 }]
      });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(trialCreditSpendDayRepository.upsert.mock.calls.map(([day]) => day.uusdSpent)).toEqual([12, 0]);
    });

    it("tells a repeated limit apart for each wallet by its own deployments", async () => {
      const [reissued, toppedUp] = [createAkashAddress(), createAkashAddress()];
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_3],
        grantMessages: [
          trialGrantMessage({ grantee: reissued, height: 1500, limit: "10000000" }),
          trialGrantMessage({ grantee: toppedUp, height: 1500, limit: "10000000" }),
          paidGrantMessage({ grantee: reissued, height: 1510, limit: "10000000" }),
          paidGrantMessage({ grantee: toppedUp, height: 1510, limit: "10000000" })
        ],
        deploymentHeights: { [toppedUp]: [1505] },
        spendByDay: {
          "2026-03-03": [
            { owner: reissued, uusdSpent: 40 },
            { owner: toppedUp, uusdSpent: 7000 }
          ]
        }
      });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-03-03", uusdSpent: 40 });
    });

    it("looks for deployments of the wallets with a repeated limit 1,000 grants at a time", async () => {
      const grantees = Array.from({ length: 1001 }, () => createAkashAddress());
      const { service, deploymentRepository } = setup({
        days: [MAR_2],
        grantMessages: [
          ...grantees.map(grantee => trialGrantMessage({ grantee, height: 1500, limit: "10000000" })),
          ...grantees.map(grantee => paidGrantMessage({ grantee, height: 1510, limit: "10000000" }))
        ]
      });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(deploymentRepository.findSpansWithDeployment.mock.calls.map(([spans]) => spans.length)).toEqual([1000, 1]);
      expect(deploymentRepository.findSpansWithDeployment.mock.calls[1][0]).toEqual([
        expect.objectContaining({ owner: grantees[1000], firstHeight: 1500, lastHeight: 1510 })
      ]);
    });

    it("stops counting a wallet at a paid grant that repeats the limit another funding wallet gave it", async () => {
      const laterGranter = createAkashAddress();
      const converted = createAkashAddress();
      const { service, trialCreditSpendDayRepository, deploymentRepository } = setup({
        days: [MAR_3],
        grantMessages: [
          trialGrantMessage({ grantee: converted, height: 1500, limit: "100000000" }),
          paidGrantMessage({ grantee: converted, height: 1510, limit: "100000000", granter: laterGranter })
        ],
        spendByDay: { "2026-03-03": [{ owner: converted, uusdSpent: 800 }] }
      });

      await service.backfill({ granters: [GRANTER, laterGranter], from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-03-03", uusdSpent: 0 });
      expect(deploymentRepository.findSpansWithDeployment).not.toHaveBeenCalled();
    });

    it("looks for no deployment when no paid grant repeats a limit", async () => {
      const converted = createAkashAddress();
      const { service, deploymentRepository } = setup({
        days: [MAR_2],
        grantMessages: [
          trialGrantMessage({ grantee: converted, height: 1500, limit: "10000000" }),
          paidGrantMessage({ grantee: converted, height: 1510, limit: "30000000" })
        ]
      });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(deploymentRepository.findSpansWithDeployment).not.toHaveBeenCalled();
    });

    it.each([
      { case: "the older authorization type", typeUrl: "/akash.deployment.v1beta3.DepositDeploymentAuthorization", limitField: "spendLimit" as const },
      { case: "the single limit of the current type", typeUrl: "/akash.escrow.v1.DepositAuthorization", limitField: "spendLimit" as const },
      { case: "the limit list of the current type", typeUrl: "/akash.escrow.v1.DepositAuthorization", limitField: "spendLimits" as const }
    ])("reads the limit of a grant from $case", async ({ typeUrl, limitField }) => {
      const reissued = createAkashAddress();
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2],
        grantMessages: [
          trialGrantMessage({ grantee: reissued, height: 1500, limit: "10000000", typeUrl, limitField }),
          paidGrantMessage({ grantee: reissued, height: 1510, limit: "10000000", typeUrl, limitField })
        ],
        spendByDay: { "2026-03-02": [{ owner: reissued, uusdSpent: 30 }] }
      });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-03-02", uusdSpent: 30 });
    });

    it("reads the same limit from a limit list and from the single limit that replaced it", async () => {
      const reissued = createAkashAddress();
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2],
        grantMessages: [
          trialGrantMessage({ grantee: reissued, height: 1500, limit: "10000000", limitField: "spendLimits" }),
          paidGrantMessage({ grantee: reissued, height: 1510, limit: "10000000", limitField: "spendLimit" })
        ],
        spendByDay: { "2026-03-02": [{ owner: reissued, uusdSpent: 30 }] }
      });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-03-02", uusdSpent: 30 });
    });

    it.each([
      { case: "the same amount in another denom", trialCoins: [{ denom: "uakt", amount: "10000000" }], paidCoins: [{ denom: "uact", amount: "10000000" }] },
      {
        case: "a second coin of another amount",
        trialCoins: [
          { denom: "uact", amount: "10000000" },
          { denom: "uakt", amount: "500" }
        ],
        paidCoins: [
          { denom: "uact", amount: "10000000" },
          { denom: "uakt", amount: "900" }
        ]
      },
      { case: "no limit at all, like the grant before it", trialCoins: [], paidCoins: [] }
    ])("ends the trial at a paid grant whose limit carries $case", async ({ trialCoins, paidCoins }) => {
      const converted = createAkashAddress();
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2],
        grantMessages: [
          trialGrantMessage({ grantee: converted, height: 1500, coins: trialCoins }),
          paidGrantMessage({ grantee: converted, height: 1510, coins: paidCoins })
        ],
        spendByDay: { "2026-03-02": [{ owner: converted, uusdSpent: 30 }] }
      });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-03-02", uusdSpent: 0 });
    });

    it("ends the trial at a paid grant whose authorization it cannot read a limit from", async () => {
      const converted = createAkashAddress();
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2],
        grantMessages: [
          trialGrantMessage({ grantee: converted, height: 1500, limit: "10000000", typeUrl: "/cosmos.authz.v1beta1.GenericAuthorization" }),
          paidGrantMessage({ grantee: converted, height: 1510, limit: "10000000", typeUrl: "/cosmos.authz.v1beta1.GenericAuthorization" })
        ],
        spendByDay: { "2026-03-02": [{ owner: converted, uusdSpent: 30 }] }
      });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-03-02", uusdSpent: 0 });
    });

    it("counts the wallets every listed granter put on a trial", async () => {
      const laterGranter = createAkashAddress();
      const [firstTrialing, secondTrialing] = [createAkashAddress(), createAkashAddress()];
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2],
        grantMessages: [
          trialGrantMessage({ grantee: firstTrialing, height: 1500 }),
          trialGrantMessage({ grantee: secondTrialing, height: 1600, granter: laterGranter })
        ],
        spendByDay: {
          "2026-03-02": [
            { owner: firstTrialing, uusdSpent: 40 },
            { owner: secondTrialing, uusdSpent: 2 }
          ]
        }
      });

      await service.backfill({ granters: [GRANTER, laterGranter], from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "mainnet", date: "2026-03-02", uusdSpent: 42 });
    });

    it("reads the grant messages from the earliest first block of the listed granters", async () => {
      const [laterGranter, latestGranter] = [createAkashAddress(), createAkashAddress()];
      const { service, grantMessageRepository } = setup({
        days: [MAR_2],
        firstGranterHeights: { [GRANTER]: 2500, [laterGranter]: 1200, [latestGranter]: 2700 },
        grantMessages: [trialGrantMessage({ height: 2600 })]
      });

      await service.backfill({ granters: [GRANTER, laterGranter, latestGranter], from: FROM });

      expect(grantMessageRepository.findBetweenHeights.mock.calls.map(([heights]) => heights)).toEqual([{ firstHeight: 1200, lastHeight: 2999 }]);
    });

    it("refuses to store anything when one of the listed granters never appears on chain, naming only that granter", async () => {
      const [laterGranter, unknownGranter] = [createAkashAddress(), createAkashAddress()];
      const { service, grantMessageRepository, trialCreditSpendDayRepository } = setup({
        days: [MAR_2],
        firstGranterHeights: { [GRANTER]: 2500, [laterGranter]: 1200, [unknownGranter]: null },
        grantMessages: [trialGrantMessage({ height: 2600 })]
      });

      await expect(service.backfill({ granters: [GRANTER, unknownGranter, laterGranter], from: FROM })).rejects.toThrow(
        new Error(`${unknownGranter} never appears on chain, so the wallets it put on a trial would be left out`)
      );

      expect(grantMessageRepository.findBetweenHeights).not.toHaveBeenCalled();
      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
    });

    it("names every listed granter that never appears on chain", async () => {
      const [unknownGranter, otherUnknownGranter] = [createAkashAddress(), createAkashAddress()];
      const { service } = setup({ days: [MAR_2], firstGranterHeights: { [GRANTER]: 2500, [unknownGranter]: null, [otherUnknownGranter]: null } });

      await expect(service.backfill({ granters: [unknownGranter, GRANTER, otherUnknownGranter], from: FROM })).rejects.toThrow(
        `${unknownGranter}, ${otherUnknownGranter} never appears on chain`
      );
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

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(trialCreditSpendDayRepository.upsert.mock.calls.map(([day]) => day.uusdSpent)).toEqual([0, 9]);
    });

    it("prices each day's leases over that day's blocks at that day's AKT price", async () => {
      const { service, leaseRepository } = setup({ days: [MAR_2, MAR_3], grantMessages: [trialGrantMessage({ height: 1500 })] });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(leaseRepository.sumSpendByOwnerBetweenHeights.mock.calls.map(([range]) => range)).toEqual([
        { firstHeight: 2000, lastHeight: 2999, aktPrice: 0.5 },
        { firstHeight: 3000, lastHeight: 3999, aktPrice: 0.4 }
      ]);
    });

    it("prices AKT leases at zero on a day that has no AKT price", async () => {
      const { service, leaseRepository } = setup({ days: [{ ...MAR_2, aktPrice: null }], grantMessages: [trialGrantMessage({ height: 1500 })] });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenCalledWith({ firstHeight: 2000, lastHeight: 2999, aktPrice: 0 });
    });

    it("reads the grant messages 400,000 blocks at a time, from the granter's first block to the end of the last day", async () => {
      const lastDay = aDay("2026-03-02", { firstBlockHeight: 900_000, lastBlockHeight: 900_500, aktPrice: 1 });
      const { service, grantMessageRepository } = setup({ days: [lastDay], firstGranterHeight: 100, grantMessages: [trialGrantMessage({ height: 150 })] });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(grantMessageRepository.findFirstHeightOf).toHaveBeenCalledWith(GRANTER);
      expect(grantMessageRepository.findBetweenHeights.mock.calls.map(([heights]) => heights)).toEqual([
        { firstHeight: 100, lastHeight: 400_099 },
        { firstHeight: 400_100, lastHeight: 800_099 },
        { firstHeight: 800_100, lastHeight: 900_500 }
      ]);
    });

    it("reads a single block when the granter's first block is the last block of the range", async () => {
      const { service, grantMessageRepository } = setup({ days: [MAR_2], firstGranterHeight: 2999, grantMessages: [trialGrantMessage({ height: 2999 })] });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(grantMessageRepository.findBetweenHeights.mock.calls.map(([heights]) => heights)).toEqual([{ firstHeight: 2999, lastHeight: 2999 }]);
    });

    it("refuses to store anything when the granter never appears on chain", async () => {
      const { service, trialCreditSpendDayRepository, grantMessageRepository } = setup({ days: [MAR_2], firstGranterHeight: null });

      await expect(service.backfill({ granters: [GRANTER], from: FROM })).rejects.toThrow(`${GRANTER} never appears on chain`);

      expect(grantMessageRepository.findBetweenHeights).not.toHaveBeenCalled();
      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
    });

    it("refuses to store anything when the granter made no grant", async () => {
      const { service, trialCreditSpendDayRepository } = setup({
        days: [MAR_2],
        grantMessages: [trialGrantMessage({ height: 1500, granter: createAkashAddress() })]
      });

      await expect(service.backfill({ granters: [GRANTER], from: FROM })).rejects.toThrow("so no wallet can be told apart as on its trial");

      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
    });

    it("names every listed granter when none of them made a grant", async () => {
      const laterGranter = createAkashAddress();
      const { service } = setup({ days: [MAR_2] });

      await expect(service.backfill({ granters: [GRANTER, laterGranter], from: FROM })).rejects.toThrow(
        `${GRANTER}, ${laterGranter} made no grant up to height 2999`
      );
    });

    it("stores nothing and reads no grants when the range has no completed day", async () => {
      const { service, trialCreditSpendDayRepository, grantMessageRepository, dayRepository } = setup({ days: [] });

      const result = await service.backfill({ granters: [GRANTER], from: FROM });

      expect(dayRepository.findCompletedDaysBetween).toHaveBeenCalledWith(FROM, undefined);
      expect(grantMessageRepository.findFirstHeightOf).not.toHaveBeenCalled();
      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
      expect(result).toEqual({ dayCount: 0 });
    });

    it("files the days under the network it runs on", async () => {
      const { service, trialCreditSpendDayRepository } = setup({ network: "sandbox", days: [MAR_2], grantMessages: [trialGrantMessage({ height: 1500 })] });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(trialCreditSpendDayRepository.upsert).toHaveBeenCalledWith({ network: "sandbox", date: "2026-03-02", uusdSpent: 0 });
    });

    it("computes and logs without storing on a dry run", async () => {
      const trialing = createAkashAddress();
      const { service, trialCreditSpendDayRepository, logger } = setup({
        days: [MAR_2],
        grantMessages: [trialGrantMessage({ grantee: trialing, height: 1500 })],
        spendByDay: { "2026-03-02": [{ owner: trialing, uusdSpent: 40 }] }
      });

      await service.backfill({ granters: [GRANTER], from: FROM, dryRun: true });

      expect(trialCreditSpendDayRepository.upsert).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "TRIAL_CREDIT_SPEND_BACKFILLED", network: "mainnet", date: "2026-03-02", uusdSpent: 40, dryRun: true });
    });

    it("logs each stored day", async () => {
      const { service, logger } = setup({ days: [MAR_2], grantMessages: [trialGrantMessage({ height: 1500 })] });

      await service.backfill({ granters: [GRANTER], from: FROM });

      expect(logger.info).toHaveBeenCalledWith({ event: "TRIAL_CREDIT_SPEND_BACKFILLED", network: "mainnet", date: "2026-03-02", uusdSpent: 0, dryRun: false });
    });
  });

  function setup(input: {
    network?: "mainnet" | "sandbox" | "testnet";
    days: CompletedDay[];
    firstGranterHeight?: number | null;
    firstGranterHeights?: Record<string, number | null>;
    grantMessages?: GrantMessage[];
    deploymentHeights?: Record<string, number[]>;
    spendByDay?: Record<string, OwnerSpend[]>;
    spendsUpTo?: (OwnerSpend & { lastHeight: number })[];
  }) {
    const dayRepository = mock<DayRepository>();
    const leaseRepository = mock<LeaseRepository>();
    const grantMessageRepository = mock<GrantMessageRepository>();
    const trialCreditSpendDayRepository = mock<TrialCreditSpendDayRepository>();
    const deploymentRepository = mock<DeploymentRepository>();
    const coreConfig = mock<CoreConfigService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    coreConfig.get.mockReturnValue(input.network ?? "mainnet");
    dayRepository.findCompletedDaysBetween.mockResolvedValue(input.days);
    grantMessageRepository.findFirstHeightOf.mockImplementation(async granter => {
      const firstHeight = input.firstGranterHeights ? input.firstGranterHeights[granter] : input.firstGranterHeight;

      return firstHeight === null ? undefined : (firstHeight ?? 1000);
    });
    grantMessageRepository.findBetweenHeights.mockImplementation(async ({ firstHeight, lastHeight }) =>
      (input.grantMessages ?? []).filter(message => message.height >= firstHeight && message.height <= lastHeight)
    );
    deploymentRepository.findSpansWithDeployment.mockImplementation(async spans =>
      spans.filter(span => (input.deploymentHeights?.[span.owner] ?? []).some(height => height >= span.firstHeight && height <= span.lastHeight))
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
      deploymentRepository,
      coreConfig,
      createLogger
    );

    return { service, dayRepository, leaseRepository, grantMessageRepository, trialCreditSpendDayRepository, deploymentRepository, logger };
  }
});

function aDay(date: string, heights: Pick<CompletedDay, "firstBlockHeight" | "lastBlockHeight" | "aktPrice">): CompletedDay {
  return { date: new Date(`${date}T00:00:00.000Z`), ...heights };
}

interface Coin {
  denom: string;
  amount: string;
}

interface GrantMessageInput {
  grantee?: string;
  height: number;
  granter?: string;
  limit?: string;
  coins?: Coin[];
  typeUrl?: string;
  limitField?: "spendLimit" | "spendLimits";
}

function trialGrantMessage(input: GrantMessageInput): GrantMessage {
  return grantMessage({ ...input, daysUntilExpiry: 30 });
}

function paidGrantMessage(input: GrantMessageInput): GrantMessage {
  return grantMessage({ ...input, daysUntilExpiry: 3650 });
}

function grantMessage(input: GrantMessageInput & { daysUntilExpiry: number }): GrantMessage {
  const grantedAt = new Date("2026-03-01T12:00:00.000Z");
  const coins = input.coins ?? (input.limit ? [{ denom: "uact", amount: input.limit }] : undefined);
  const data = MsgGrant.encode({
    granter: input.granter ?? GRANTER,
    grantee: input.grantee ?? createAkashAddress(),
    grant: { authorization: coins ? depositAuthorization(coins, input) : undefined, expiration: addDays(grantedAt, input.daysUntilExpiry) }
  }).finish();

  return { height: input.height, grantedAt, data };
}

function depositAuthorization(coins: Coin[], input: Pick<GrantMessageInput, "typeUrl" | "limitField">) {
  const limits =
    input.limitField === "spendLimit"
      ? { spendLimit: coins[0] }
      : { spendLimit: coins.length ? { denom: "uakt", amount: "0" } : undefined, spendLimits: coins };

  return {
    typeUrl: input.typeUrl ?? `/${DepositAuthorization.$type}`,
    value: DepositAuthorization.encode(DepositAuthorization.fromPartial(limits)).finish()
  };
}
