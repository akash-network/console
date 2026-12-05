import { describe, expect, it } from "bun:test";
import { addDays } from "date-fns";

import type { DepositGrant } from "./trial-periods";
import { findLastTrialHeightBetween, findTrialPeriods } from "./trial-periods";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

const GRANTED_AT = new Date("2026-03-01T12:00:00.000Z");

describe("trial periods", () => {
  describe(findTrialPeriods.name, () => {
    it("puts a wallet on its trial from its first grant when that grant expires within weeks", () => {
      const grantee = createAkashAddress();

      const periods = findTrialPeriods([trialGrant(grantee, 100)]);

      expect(periods).toEqual(new Map([[grantee, { firstHeight: 100 }]]));
    });

    it("ends the trial at the wallet's first grant that runs for years", () => {
      const grantee = createAkashAddress();

      const periods = findTrialPeriods([trialGrant(grantee, 100), paidGrant(grantee, 250)]);

      expect(periods.get(grantee)).toEqual({ firstHeight: 100, endHeight: 250 });
    });

    it("ends the trial at the wallet's first grant that never expires", () => {
      const grantee = createAkashAddress();

      const periods = findTrialPeriods([trialGrant(grantee, 100), { grantee, height: 250, grantedAt: GRANTED_AT }]);

      expect(periods.get(grantee)).toEqual({ firstHeight: 100, endHeight: 250 });
    });

    it("keeps the first trial grant as the start when the trial is granted again", () => {
      const grantee = createAkashAddress();

      const periods = findTrialPeriods([trialGrant(grantee, 100), trialGrant(grantee, 180)]);

      expect(periods.get(grantee)).toEqual({ firstHeight: 100 });
    });

    it("keeps the first paid grant as the end whatever is granted afterwards", () => {
      const grantee = createAkashAddress();

      const periods = findTrialPeriods([trialGrant(grantee, 100), paidGrant(grantee, 250), trialGrant(grantee, 300), paidGrant(grantee, 400)]);

      expect(periods.get(grantee)).toEqual({ firstHeight: 100, endHeight: 250 });
    });

    it("never puts on trial a wallet whose first grant is a paid one", () => {
      const grantee = createAkashAddress();

      const periods = findTrialPeriods([paidGrant(grantee, 100), trialGrant(grantee, 180)]);

      expect(periods.has(grantee)).toBe(false);
    });

    it("tells each wallet apart by its own grants", () => {
      const trialing = createAkashAddress();
      const paying = createAkashAddress();

      const periods = findTrialPeriods([paidGrant(paying, 90), trialGrant(trialing, 100)]);

      expect([...periods.keys()]).toEqual([trialing]);
    });

    it.each([
      { daysUntilExpiry: 400, isTrial: true },
      { daysUntilExpiry: 401, isTrial: false }
    ])("counts a first grant that expires $daysUntilExpiry days out as a trial grant: $isTrial", ({ daysUntilExpiry, isTrial }) => {
      const grantee = createAkashAddress();

      const periods = findTrialPeriods([{ grantee, height: 100, grantedAt: GRANTED_AT, expiresAt: addDays(GRANTED_AT, daysUntilExpiry) }]);

      expect(periods.has(grantee)).toBe(isTrial);
    });
  });

  describe(findLastTrialHeightBetween.name, () => {
    const heights = { firstHeight: 1000, lastHeight: 1999 };

    it.each([
      { case: "a wallet with no trial", period: undefined, expected: undefined },
      { case: "a trial that started before the range and has not ended", period: { firstHeight: 500 }, expected: 1999 },
      { case: "a trial that started on the last block of the range", period: { firstHeight: 1999 }, expected: 1999 },
      { case: "a trial that started after the range", period: { firstHeight: 2000 }, expected: undefined },
      { case: "a trial that ended inside the range", period: { firstHeight: 500, endHeight: 1400 }, expected: 1399 },
      { case: "a trial that ended one block into the range", period: { firstHeight: 500, endHeight: 1001 }, expected: 1000 },
      { case: "a trial that ended on the first block of the range", period: { firstHeight: 500, endHeight: 1000 }, expected: undefined },
      { case: "a trial that ended before the range", period: { firstHeight: 500, endHeight: 900 }, expected: undefined },
      { case: "a trial that ended on the block after the range", period: { firstHeight: 500, endHeight: 2000 }, expected: 1999 },
      { case: "a trial that ended long after the range", period: { firstHeight: 500, endHeight: 5000 }, expected: 1999 }
    ])("is $expected for $case", ({ period, expected }) => {
      expect(findLastTrialHeightBetween(period, heights)).toBe(expected);
    });
  });
});

function trialGrant(grantee: string, height: number): DepositGrant {
  return { grantee, height, grantedAt: GRANTED_AT, expiresAt: addDays(GRANTED_AT, 30) };
}

function paidGrant(grantee: string, height: number): DepositGrant {
  return { grantee, height, grantedAt: GRANTED_AT, expiresAt: addDays(GRANTED_AT, 3650) };
}
