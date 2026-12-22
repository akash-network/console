import { fromHex, toBase64 } from "@cosmjs/encoding";
import {
  QueryValidatorCommissionRequest,
  QueryValidatorCommissionResponse,
  QueryValidatorOutstandingRewardsRequest,
  QueryValidatorOutstandingRewardsResponse
} from "cosmjs-types/cosmos/distribution/v1beta1/query";
import { describe, expect, it } from "vitest";

import {
  decodeCommission,
  decodeOutstandingRewards,
  decodeWholeCommission,
  encodeCommissionRequest,
  encodeOutstandingRewardsRequest
} from "@src/staking/validator-rewards-query";

const OPERATOR = "akashvaloper1abc";
const CHAIN_COINS = [
  { denom: "uakt", amount: "1234500000000000000000" },
  { denom: "ibc/usdc", amount: "1" }
];
const COINS = [
  { denom: "uakt", amount: "1234.500000000000000000" },
  { denom: "ibc/usdc", amount: "0.000000000000000001" }
];

describe("validator-rewards-query", () => {
  it("asks for one validator's rewards and commission", () => {
    expect(QueryValidatorOutstandingRewardsRequest.decode(fromHex(encodeOutstandingRewardsRequest(OPERATOR)))).toEqual({ validatorAddress: OPERATOR });
    expect(QueryValidatorCommissionRequest.decode(fromHex(encodeCommissionRequest(OPERATOR)))).toEqual({ validatorAddress: OPERATOR });
  });

  it("scales every coin of the answers", () => {
    const rewards = QueryValidatorOutstandingRewardsResponse.fromPartial({ rewards: { rewards: CHAIN_COINS } });
    const commission = QueryValidatorCommissionResponse.fromPartial({ commission: { commission: CHAIN_COINS } });

    expect(decodeOutstandingRewards(toBase64(QueryValidatorOutstandingRewardsResponse.encode(rewards).finish()))).toEqual(COINS);
    expect(decodeCommission(toBase64(QueryValidatorCommissionResponse.encode(commission).finish()))).toEqual(COINS);
  });

  it("counts only the whole units of a commission a withdrawal would pay", () => {
    const commission = QueryValidatorCommissionResponse.fromPartial({ commission: { commission: CHAIN_COINS } });

    expect(decodeWholeCommission(toBase64(QueryValidatorCommissionResponse.encode(commission).finish()))).toEqual([{ denom: "uakt", amount: "1234" }]);
    expect(decodeWholeCommission(null)).toEqual([]);
  });

  it("reads an empty answer as nothing owed", () => {
    expect(decodeOutstandingRewards(null)).toEqual([]);
    expect(decodeCommission(null)).toEqual([]);
  });
});
