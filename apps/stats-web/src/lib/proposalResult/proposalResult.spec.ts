import { describe, expect, it } from "vitest";

import { toTallyChecks, toVoteShares } from "./proposalResult";

const RULES = { quorum: "0.334", threshold: "0.5", vetoThreshold: "0.334" };
const NO_VOTES = { yes: "0", abstain: "0", no: "0", noWithVeto: "0" };

describe(toVoteShares.name, () => {
  it("gives each option its stake and share of all the votes", () => {
    expect(toVoteShares({ yes: "600", abstain: "200", no: "150", noWithVeto: "50" })).toEqual([
      { option: "yes", uakt: 600, percent: 60 },
      { option: "no", uakt: 150, percent: 15 },
      { option: "noWithVeto", uakt: 50, percent: 5 },
      { option: "abstain", uakt: 200, percent: 20 }
    ]);
  });

  it("gives every option nothing when nobody voted", () => {
    expect(toVoteShares(NO_VOTES).map(({ percent }) => percent)).toEqual([0, 0, 0, 0]);
  });
});

describe(toTallyChecks.name, () => {
  it("leaves abstain out of the share of yes but counts it for the turnout and the veto", () => {
    const checks = toTallyChecks({ finalTally: { yes: "600", abstain: "200", no: "150", noWithVeto: "50" }, bondedTokens: "4000", tallyRules: RULES });

    expect(checks).toEqual({
      turnout: { percent: 25, limitPercent: 33.4, isMet: false },
      yes: { percent: 75, limitPercent: 50, isMet: true },
      veto: { percent: 5, limitPercent: 33.4, isMet: true }
    });
  });

  it("needs the turnout to reach the quorum, yes to exceed the threshold, and veto to exceed its own to reject", () => {
    const rules = { quorum: "0.5", threshold: "0.5", vetoThreshold: "0.5" };

    const atTheLimits = toTallyChecks({ finalTally: { yes: "50", abstain: "0", no: "0", noWithVeto: "50" }, bondedTokens: "200", tallyRules: rules });

    expect([atTheLimits?.turnout?.isMet, atTheLimits?.yes.isMet, atTheLimits?.veto.isMet]).toEqual([true, false, true]);
    expect(toTallyChecks({ finalTally: { ...NO_VOTES, noWithVeto: "1" }, bondedTokens: "1", tallyRules: rules })?.veto.isMet).toBe(false);
  });

  it("leaves the turnout out when the bonded stake is not known", () => {
    const checks = toTallyChecks({ finalTally: NO_VOTES, bondedTokens: null, tallyRules: RULES });

    expect(checks?.turnout).toBeNull();
    expect(checks?.yes.percent).toBe(0);
  });

  it("checks nothing without a tally or the rules", () => {
    expect(toTallyChecks({ finalTally: null, bondedTokens: "1", tallyRules: RULES })).toBeNull();
    expect(toTallyChecks({ finalTally: NO_VOTES, bondedTokens: "1", tallyRules: null })).toBeNull();
  });
});
