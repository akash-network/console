import { fromBase64, toHex } from "@cosmjs/encoding";
import type { DecCoin } from "cosmjs-types/cosmos/base/v1beta1/coin";
import {
  QueryValidatorCommissionRequest,
  QueryValidatorCommissionResponse,
  QueryValidatorOutstandingRewardsRequest,
  QueryValidatorOutstandingRewardsResponse
} from "cosmjs-types/cosmos/distribution/v1beta1/query";

import type { FeeCoin } from "@src/db/schema";
import { formatDec } from "@src/staking/staking-query";

export const VALIDATOR_OUTSTANDING_REWARDS_PATH = "/cosmos.distribution.v1beta1.Query/ValidatorOutstandingRewards";
export const VALIDATOR_COMMISSION_PATH = "/cosmos.distribution.v1beta1.Query/ValidatorCommission";

export function encodeOutstandingRewardsRequest(validatorAddress: string): string {
  return toHex(QueryValidatorOutstandingRewardsRequest.encode({ validatorAddress }).finish());
}

export function encodeCommissionRequest(validatorAddress: string): string {
  return toHex(QueryValidatorCommissionRequest.encode({ validatorAddress }).finish());
}

export function decodeOutstandingRewards(value: string | null): FeeCoin[] {
  return toCoins(QueryValidatorOutstandingRewardsResponse.decode(bytesOf(value)).rewards.rewards);
}

export function decodeCommission(value: string | null): FeeCoin[] {
  return toCoins(QueryValidatorCommissionResponse.decode(bytesOf(value)).commission.commission);
}

function bytesOf(value: string | null): Uint8Array {
  return value ? fromBase64(value) : new Uint8Array();
}

function toCoins(coins: DecCoin[]): FeeCoin[] {
  return coins.map(({ denom, amount }) => ({ denom, amount: formatDec(amount) }));
}
