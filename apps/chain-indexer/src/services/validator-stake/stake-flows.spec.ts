import { describe, expect, it } from "vitest";

import type { StakeFlowRow } from "@src/services/validator-stake/stake-flows";
import { toStakeFlows } from "@src/services/validator-stake/stake-flows";

const BETA = { operatorAddress: "akashvaloper1beta", moniker: "Beta", avatarUrl: null };
const GAMMA = { operatorAddress: "akashvaloper1gamma", moniker: null, avatarUrl: null };

describe(toStakeFlows.name, () => {
  it("adds up what came and left, and what moved between the validator and each other one", () => {
    const rows: StakeFlowRow[] = [
      { type: "delegate", otherValidator: null, amount: "9007199254740993" },
      { type: "undelegate", otherValidator: null, amount: "500" },
      { type: "cancel_undelegation", otherValidator: null, amount: "200" },
      { type: "redelegate_in", otherValidator: BETA, amount: "40" },
      { type: "redelegate_out", otherValidator: BETA, amount: "10" },
      { type: "redelegate_out", otherValidator: GAMMA, amount: "90" }
    ];

    expect(toStakeFlows(rows)).toEqual({
      delegated: "9007199254740993",
      undelegated: "500",
      undelegationCancelled: "200",
      redelegatedIn: "40",
      redelegatedOut: "100",
      net: "9007199254740633",
      validators: [
        { validator: GAMMA, redelegatedIn: "0", redelegatedOut: "90", net: "-90" },
        { validator: BETA, redelegatedIn: "40", redelegatedOut: "10", net: "30" }
      ]
    });
  });

  it("is all zeros when nothing moved", () => {
    expect(toStakeFlows([])).toEqual({
      delegated: "0",
      undelegated: "0",
      undelegationCancelled: "0",
      redelegatedIn: "0",
      redelegatedOut: "0",
      net: "0",
      validators: []
    });
  });
});
