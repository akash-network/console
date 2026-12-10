import { describe, expect, it } from "vitest";

import { escrowRulesOf } from "@src/akash/escrow-rules";

describe(escrowRulesOf.name, () => {
  it.each([
    ["mainnet", 24_332_547],
    ["sandbox", 747_200],
    ["testnet", 1]
  ] as const)("starts whole-unit settlement on %s at height %i", (network, height) => {
    expect(escrowRulesOf(network)).toEqual({ wholeUnitSettlementHeight: height });
  });
});
