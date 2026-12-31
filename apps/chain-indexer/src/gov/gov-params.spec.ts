import { describe, expect, it } from "vitest";

import { tallyRulesOf } from "@src/gov/gov-params";

const GOV_PARAMS = { quorum: "0.334", threshold: "0.5", expedited_threshold: "0.667", veto_threshold: "0.335", voting_period: "604800s" };

describe("tallyRulesOf", () => {
  it.each([
    [false, "0.5"],
    [true, "0.667"]
  ])("reads the rules of a proposal whose expedited is %s", (expedited, threshold) => {
    expect(tallyRulesOf({ gov: GOV_PARAMS }, expedited)).toEqual({ quorum: "0.334", threshold, vetoThreshold: "0.335" });
  });

  it("returns null when the chain's gov params are missing a rule", () => {
    expect(tallyRulesOf({ gov: { quorum: "0.334" } }, false)).toBeNull();
    expect(tallyRulesOf({}, false)).toBeNull();
  });
});
