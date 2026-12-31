import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { filterValidatorVotes, voteLabel } from "./proposalVotes";

import type { ProposalVote, ValidatorVote } from "@/services/explorer-api/explorer-api.service";

const YES: ProposalVote["options"] = [{ option: "yes", weight: "1.000000000000000000" }];
const SPLIT: ProposalVote["options"] = [
  { option: "no_with_veto", weight: "0.666700000000000000" },
  { option: "abstain", weight: "0.333300000000000000" }
];

describe(voteLabel.name, () => {
  it("names the option of a whole vote", () => {
    expect(voteLabel(YES)).toBe("Yes");
  });

  it("gives the weight of each option of a split vote", () => {
    expect(voteLabel(SPLIT)).toBe("No with veto 66.67% · Abstain 33.33%");
  });
});

describe(filterValidatorVotes.name, () => {
  it.each([
    [undefined, ["Yes", "Split", "Silent"]],
    ["yes", ["Yes"]],
    ["abstain", ["Split"]],
    ["no", []],
    ["none", ["Silent"]]
  ] as const)("keeps the validators matching %s", (filter, monikers) => {
    const votes = [validatorVote("Yes", YES), validatorVote("Split", SPLIT), validatorVote("Silent", null)];

    expect(filterValidatorVotes(votes, filter).map(({ moniker }) => moniker)).toEqual(monikers);
  });

  function validatorVote(moniker: string, options: ProposalVote["options"] | null): ValidatorVote {
    return mock<ValidatorVote>({ moniker, vote: options && { options, height: 1, datetime: null, txHash: null } });
  }
});
