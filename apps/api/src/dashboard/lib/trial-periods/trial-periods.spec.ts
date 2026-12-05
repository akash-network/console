import { addDays, addSeconds } from "date-fns";
import { describe, expect, it } from "bun:test";

import type { DepositGrant } from "./trial-periods";
import { findLastTrialHeightBetween, findRepeatedLimitGrants, findTrialPeriods } from "./trial-periods";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

const GRANTED_AT = new Date("2026-03-01T12:00:00.000Z");
const GRANTER = createAkashAddress();
const TRIAL_GRANT_DAYS = 30;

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

      const periods = findTrialPeriods([trialGrant(grantee, 100), { granter: GRANTER, grantee, height: 250, grantedAt: GRANTED_AT }]);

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

    it("keeps the trial running through a paid grant named as reissued", () => {
      const grantee = createAkashAddress();
      const reissued = paidGrant(grantee, 105);

      const periods = findTrialPeriods([trialGrant(grantee, 100), reissued], new Set([reissued]));

      expect(periods.get(grantee)).toEqual({ firstHeight: 100 });
    });

    it("ends the trial at the first paid grant that is not named as reissued, after one that is", () => {
      const grantee = createAkashAddress();
      const reissued = paidGrant(grantee, 105);

      const periods = findTrialPeriods([trialGrant(grantee, 100), reissued, paidGrant(grantee, 300), paidGrant(grantee, 400)], new Set([reissued]));

      expect(periods.get(grantee)).toEqual({ firstHeight: 100, endHeight: 300 });
    });

    it("ends the trial at a paid grant that repeats a limit but is not named as reissued", () => {
      const grantee = createAkashAddress();

      const periods = findTrialPeriods([trialGrant(grantee, 100, { limit: "100000000uact" }), paidGrant(grantee, 250, { limit: "100000000uact" })]);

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

      const periods = findTrialPeriods([{ granter: GRANTER, grantee, height: 100, grantedAt: GRANTED_AT, expiresAt: addDays(GRANTED_AT, daysUntilExpiry) }]);

      expect(periods.has(grantee)).toBe(isTrial);
    });
  });

  describe(findRepeatedLimitGrants.name, () => {
    it("returns a paid grant that repeats the limit of the grant before it, with the height of that grant", () => {
      const grantee = createAkashAddress();
      const repeated = paidGrant(grantee, 105, { limit: "10000000uact" });

      const repeatedLimitGrants = findRepeatedLimitGrants([trialGrant(grantee, 100, { limit: "10000000uact" }), repeated]);

      expect(repeatedLimitGrants).toEqual([{ grant: repeated, previousHeight: 100 }]);
    });

    it("returns a grant that never expires and repeats the limit of the grant before it", () => {
      const grantee = createAkashAddress();
      const repeated = { granter: GRANTER, grantee, height: 250, grantedAt: GRANTED_AT, limit: "10000000uact" };

      const repeatedLimitGrants = findRepeatedLimitGrants([trialGrant(grantee, 100, { limit: "10000000uact" }), repeated]);

      expect(repeatedLimitGrants).toEqual([{ grant: repeated, previousHeight: 100 }]);
    });

    it("returns a paid grant that repeats the limit of a grant that never expires", () => {
      const grantee = createAkashAddress();
      const repeated = paidGrant(grantee, 300, { limit: "10000000uact" });

      const repeatedLimitGrants = findRepeatedLimitGrants([{ granter: GRANTER, grantee, height: 250, grantedAt: GRANTED_AT, limit: "10000000uact" }, repeated]);

      expect(repeatedLimitGrants).toEqual([{ grant: repeated, previousHeight: 250 }]);
    });

    it("leaves out a paid grant that changes the limit", () => {
      const grantee = createAkashAddress();

      const repeatedLimitGrants = findRepeatedLimitGrants([
        trialGrant(grantee, 100, { limit: "10000000uact" }),
        paidGrant(grantee, 105, { limit: "30000000uact" })
      ]);

      expect(repeatedLimitGrants).toEqual([]);
    });

    it("leaves out a paid grant that repeats the limit another granter gave the wallet", () => {
      const grantee = createAkashAddress();

      const repeatedLimitGrants = findRepeatedLimitGrants([
        trialGrant(grantee, 100, { limit: "100000000uact" }),
        paidGrant(grantee, 105, { limit: "100000000uact", granter: createAkashAddress() })
      ]);

      expect(repeatedLimitGrants).toEqual([]);
    });

    it("compares a paid grant with the last grant of its own granter when another granter granted in between", () => {
      const grantee = createAkashAddress();
      const repeated = paidGrant(grantee, 120, { limit: "100000000uact" });

      const repeatedLimitGrants = findRepeatedLimitGrants([
        trialGrant(grantee, 100, { limit: "100000000uact" }),
        paidGrant(grantee, 110, { limit: "5000000uact", granter: createAkashAddress() }),
        repeated
      ]);

      expect(repeatedLimitGrants).toEqual([{ grant: repeated, previousHeight: 100 }]);
    });

    it("leaves out a trial grant that repeats the limit", () => {
      const grantee = createAkashAddress();

      const repeatedLimitGrants = findRepeatedLimitGrants([
        trialGrant(grantee, 100, { limit: "10000000uact" }),
        trialGrant(grantee, 105, { limit: "10000000uact" })
      ]);

      expect(repeatedLimitGrants).toEqual([]);
    });

    it("leaves out a paid grant when neither it nor the grant before it carries a limit", () => {
      const grantee = createAkashAddress();

      const repeatedLimitGrants = findRepeatedLimitGrants([trialGrant(grantee, 100), paidGrant(grantee, 250)]);

      expect(repeatedLimitGrants).toEqual([]);
    });

    it("leaves out the first grant of a wallet", () => {
      const repeatedLimitGrants = findRepeatedLimitGrants([paidGrant(createAkashAddress(), 100, { limit: "10000000uact" })]);

      expect(repeatedLimitGrants).toEqual([]);
    });

    it("compares a paid grant with the limit of the grant right before it, not the first one", () => {
      const grantee = createAkashAddress();
      const grants = [
        trialGrant(grantee, 100, { limit: "10000000uact" }),
        trialGrant(grantee, 180, { limit: "7000000uact" }),
        paidGrant(grantee, 250, { limit: "10000000uact" }),
        paidGrant(grantee, 400, { limit: "10000000uact" })
      ];

      const repeatedLimitGrants = findRepeatedLimitGrants(grants);

      expect(repeatedLimitGrants).toEqual([{ grant: grants[3], previousHeight: 250 }]);
    });

    it("keeps each wallet's own limit when telling a repeated limit apart", () => {
      const [repeating, changing] = [createAkashAddress(), createAkashAddress()];
      const repeated = paidGrant(repeating, 210, { limit: "10000000uact" });

      const repeatedLimitGrants = findRepeatedLimitGrants([
        trialGrant(repeating, 100, { limit: "10000000uact" }),
        trialGrant(changing, 110, { limit: "5000000uact" }),
        paidGrant(changing, 200, { limit: "10000000uact" }),
        repeated
      ]);

      expect(repeatedLimitGrants).toEqual([{ grant: repeated, previousHeight: 100 }]);
    });

    it.each([
      { case: "had expired the moment it was made", secondsAfterExpiry: 0, isRepeated: false },
      { case: "still had a second to run", secondsAfterExpiry: -1, isRepeated: true }
    ])("counts a paid grant as repeating the limit of a trial grant that $case: $isRepeated", ({ secondsAfterExpiry, isRepeated }) => {
      const grantee = createAkashAddress();
      const trial = trialGrant(grantee, 100, { limit: "100000000uact" });
      const grantedAt = addSeconds(addDays(GRANTED_AT, TRIAL_GRANT_DAYS), secondsAfterExpiry);

      const repeatedLimitGrants = findRepeatedLimitGrants([trial, paidGrant(grantee, 900, { limit: "100000000uact", grantedAt })]);

      expect(repeatedLimitGrants).toHaveLength(isRepeated ? 1 : 0);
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

function trialGrant(grantee: string, height: number, input: { limit?: string } = {}): DepositGrant {
  return { granter: GRANTER, grantee, height, grantedAt: GRANTED_AT, expiresAt: addDays(GRANTED_AT, TRIAL_GRANT_DAYS), limit: input.limit };
}

function paidGrant(grantee: string, height: number, input: { limit?: string; grantedAt?: Date; granter?: string } = {}): DepositGrant {
  const grantedAt = input.grantedAt ?? GRANTED_AT;

  return { granter: input.granter ?? GRANTER, grantee, height, grantedAt, expiresAt: addDays(grantedAt, 3650), limit: input.limit };
}
