import { toHex } from "@cosmjs/encoding";
import { QueryAccountRequest } from "cosmjs-types/cosmos/auth/v1beta1/query";
import {
  QueryAllBalancesRequest,
  QueryAllBalancesResponse,
  QuerySpendableBalancesRequest,
  QuerySpendableBalancesResponse
} from "cosmjs-types/cosmos/bank/v1beta1/query";
import type { Coin } from "cosmjs-types/cosmos/base/v1beta1/coin";
import { QueryDelegationTotalRewardsRequest, QueryDelegationTotalRewardsResponse } from "cosmjs-types/cosmos/distribution/v1beta1/query";
import {
  QueryDelegatorDelegationsRequest,
  QueryDelegatorDelegationsResponse,
  QueryDelegatorUnbondingDelegationsRequest,
  QueryDelegatorUnbondingDelegationsResponse
} from "cosmjs-types/cosmos/staking/v1beta1/query";

import type { FeeCoin } from "@src/db/schema";
import type { Page } from "@src/staking/staking-query";
import { nextKeyOf, pageRequest, toDate } from "@src/staking/staking-query";
import { bytesOf, wholeCoins } from "@src/staking/validator-rewards-query";

export const ACCOUNT_PATH = "/cosmos.auth.v1beta1.Query/Account";
export const ALL_BALANCES_PATH = "/cosmos.bank.v1beta1.Query/AllBalances";
export const SPENDABLE_BALANCES_PATH = "/cosmos.bank.v1beta1.Query/SpendableBalances";
export const DELEGATION_REWARDS_PATH = "/cosmos.distribution.v1beta1.Query/DelegationTotalRewards";
export const DELEGATIONS_PATH = "/cosmos.staking.v1beta1.Query/DelegatorDelegations";
export const UNBONDINGS_PATH = "/cosmos.staking.v1beta1.Query/DelegatorUnbondingDelegations";

/** The codes the chain answers with when an account or a validator does not exist. */
export const ACCOUNT_ABSENT_CODE = 22;
export const VALIDATOR_ABSENT_CODE = 6;

export interface ChainDelegation {
  operatorAddress: string;
  balance: FeeCoin;
}

export interface ChainUnbonding {
  operatorAddress: string;
  creationHeight: number;
  completionTime: Date;
  balance: string;
}

export interface PagedQuery<T> {
  path: string;
  encode: (address: string, pageKey: Uint8Array) => string;
  decode: (value: string | null) => Page<T>;
}

export const BALANCES_QUERY: PagedQuery<FeeCoin> = {
  path: ALL_BALANCES_PATH,
  encode: (address, key) => toHex(QueryAllBalancesRequest.encode(QueryAllBalancesRequest.fromPartial({ address, pagination: pageRequest(key) })).finish()),
  decode: value => {
    const { balances, pagination } = QueryAllBalancesResponse.decode(bytesOf(value));
    return { items: balances.map(toCoin), nextKey: nextKeyOf(pagination?.nextKey) };
  }
};

export const SPENDABLE_BALANCES_QUERY: PagedQuery<FeeCoin> = {
  path: SPENDABLE_BALANCES_PATH,
  encode: (address, key) =>
    toHex(QuerySpendableBalancesRequest.encode(QuerySpendableBalancesRequest.fromPartial({ address, pagination: pageRequest(key) })).finish()),
  decode: value => {
    const { balances, pagination } = QuerySpendableBalancesResponse.decode(bytesOf(value));
    return { items: balances.map(toCoin), nextKey: nextKeyOf(pagination?.nextKey) };
  }
};

export const DELEGATIONS_QUERY: PagedQuery<ChainDelegation> = {
  path: DELEGATIONS_PATH,
  encode: (delegatorAddr, key) =>
    toHex(QueryDelegatorDelegationsRequest.encode(QueryDelegatorDelegationsRequest.fromPartial({ delegatorAddr, pagination: pageRequest(key) })).finish()),
  decode: value => {
    const { delegationResponses, pagination } = QueryDelegatorDelegationsResponse.decode(bytesOf(value));
    return {
      items: delegationResponses.map(({ delegation, balance }) => ({ operatorAddress: delegation.validatorAddress, balance: toCoin(balance) })),
      nextKey: nextKeyOf(pagination?.nextKey)
    };
  }
};

export const UNBONDINGS_QUERY: PagedQuery<ChainUnbonding> = {
  path: UNBONDINGS_PATH,
  encode: (delegatorAddr, key) =>
    toHex(
      QueryDelegatorUnbondingDelegationsRequest.encode(
        QueryDelegatorUnbondingDelegationsRequest.fromPartial({ delegatorAddr, pagination: pageRequest(key) })
      ).finish()
    ),
  decode: value => {
    const { unbondingResponses, pagination } = QueryDelegatorUnbondingDelegationsResponse.decode(bytesOf(value));
    return {
      items: unbondingResponses.flatMap(({ validatorAddress, entries }) =>
        entries.map(entry => ({
          operatorAddress: validatorAddress,
          creationHeight: Number(entry.creationHeight),
          completionTime: toDate(entry.completionTime),
          balance: entry.balance
        }))
      ),
      nextKey: nextKeyOf(pagination?.nextKey)
    };
  }
};

export function encodeAccountRequest(address: string): string {
  return toHex(QueryAccountRequest.encode({ address }).finish());
}

export function encodeRewardsRequest(delegatorAddress: string): string {
  return toHex(QueryDelegationTotalRewardsRequest.encode({ delegatorAddress }).finish());
}

/** What each validator owes the delegator, in the whole units a withdrawal pays out. */
export function decodeRewards(value: string | null): Map<string, FeeCoin[]> {
  const { rewards } = QueryDelegationTotalRewardsResponse.decode(bytesOf(value));
  return new Map(rewards.map(({ validatorAddress, reward }) => [validatorAddress, wholeCoins(reward)]));
}

function toCoin({ denom, amount }: Coin): FeeCoin {
  return { denom, amount };
}
