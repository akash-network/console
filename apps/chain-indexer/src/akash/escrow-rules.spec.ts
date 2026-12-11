import { describe, expect, it } from "vitest";

import { escrowRulesOf } from "@src/akash/escrow-rules";

describe(escrowRulesOf.name, () => {
  it.each([
    ["mainnet", { paymentOrderSettlementHeight: 23_939_793, wholeUnitSettlementHeight: 24_332_547, sameBlockPayoutHeight: 29_399_482, usdcForcedCloseHeight: 24_332_547 }],
    ["sandbox", { paymentOrderSettlementHeight: 202_555, wholeUnitSettlementHeight: 747_200, sameBlockPayoutHeight: 6_081_150, usdcForcedCloseHeight: null }],
    ["testnet", { paymentOrderSettlementHeight: 1, wholeUnitSettlementHeight: 1, sameBlockPayoutHeight: 1, usdcForcedCloseHeight: null }]
  ] as const)("follows the akash-node upgrade heights of %s", (network, rules) => {
    expect(escrowRulesOf(network)).toEqual(rules);
  });
});
