import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { LeaseRepository, OwnerSpend } from "@src/deployment/repositories/lease/lease.repository";
import type { CompletedDay } from "@src/gpu/repositories/day.repository";
import { TrialCreditSpendOfDayService } from "./trial-credit-spend-of-day.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

const DAY: CompletedDay = { date: new Date("2026-12-02T00:00:00.000Z"), firstBlockHeight: 2000, lastBlockHeight: 2999, aktPrice: 0.5 };

describe(TrialCreditSpendOfDayService.name, () => {
  describe("sum", () => {
    it("adds up the whole day of every owner still on its trial at the day's last block", async () => {
      const [first, second, notOnTrial] = [createAkashAddress(), createAkashAddress(), createAkashAddress()];
      const { service, leaseRepository } = setup({
        wholeDaySpends: [
          { owner: first, uusdSpent: 40 },
          { owner: second, uusdSpent: 2 },
          { owner: notOnTrial, uusdSpent: 7000 }
        ]
      });

      const uusdSpent = await service.sum(
        DAY,
        async () =>
          new Map([
            [first, 2999],
            [second, 2999]
          ])
      );

      expect(uusdSpent).toBe(42);
      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenCalledTimes(1);
      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenCalledWith({ firstHeight: 2000, lastHeight: 2999, aktPrice: 0.5 });
    });

    it("counts an owner whose trial ended during the day only up to its last trial block", async () => {
      const owner = createAkashAddress();
      const { service, leaseRepository } = setup({
        wholeDaySpends: [{ owner, uusdSpent: 900 }],
        spendsUpTo: [{ owner, lastHeight: 2598, uusdSpent: 6 }]
      });

      const uusdSpent = await service.sum(DAY, async () => new Map([[owner, 2598]]));

      expect(uusdSpent).toBe(6);
      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenLastCalledWith({ firstHeight: 2000, lastHeight: 2598, aktPrice: 0.5, owner });
    });

    it("counts nothing for an owner that spent nothing before its trial ended", async () => {
      const owner = createAkashAddress();
      const { service } = setup({ wholeDaySpends: [{ owner, uusdSpent: 900 }] });

      const uusdSpent = await service.sum(DAY, async () => new Map([[owner, 2100]]));

      expect(uusdSpent).toBe(0);
    });

    it("counts the whole day for an owner whose last trial block is past the day", async () => {
      const owner = createAkashAddress();
      const { service, leaseRepository } = setup({ wholeDaySpends: [{ owner, uusdSpent: 15 }] });

      const uusdSpent = await service.sum(DAY, async () => new Map([[owner, 5000]]));

      expect(uusdSpent).toBe(15);
      expect(leaseRepository.sumSpendByOwnerBetweenHeights).toHaveBeenCalledTimes(1);
    });

    it("asks which of the owners that spent on the day were on their trial", async () => {
      const [first, second] = [createAkashAddress(), createAkashAddress()];
      const { service } = setup({
        wholeDaySpends: [
          { owner: first, uusdSpent: 1 },
          { owner: second, uusdSpent: 2 }
        ]
      });
      const askedOwners: string[][] = [];

      await service.sum(DAY, async owners => {
        askedOwners.push(owners);
        return new Map();
      });

      expect(askedOwners).toEqual([[first, second]]);
    });

    it("prices AKT leases at zero on a day that has no AKT price", async () => {
      const owner = createAkashAddress();
      const { service, leaseRepository } = setup({ wholeDaySpends: [{ owner, uusdSpent: 900 }] });

      await service.sum({ ...DAY, aktPrice: null }, async () => new Map([[owner, 2598]]));

      expect(leaseRepository.sumSpendByOwnerBetweenHeights.mock.calls.map(([range]) => range.aktPrice)).toEqual([0, 0]);
    });
  });

  function setup(input: { wholeDaySpends: OwnerSpend[]; spendsUpTo?: (OwnerSpend & { lastHeight: number })[] }) {
    const leaseRepository = mock<LeaseRepository>();

    leaseRepository.sumSpendByOwnerBetweenHeights.mockImplementation(async ({ owner, lastHeight }) => {
      if (!owner) return input.wholeDaySpends;

      return (input.spendsUpTo ?? []).filter(spend => spend.owner === owner && spend.lastHeight === lastHeight).map(({ uusdSpent }) => ({ owner, uusdSpent }));
    });

    return { service: new TrialCreditSpendOfDayService(leaseRepository), leaseRepository };
  }
});
