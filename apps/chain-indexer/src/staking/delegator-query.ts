import { fromBase64, toHex } from "@cosmjs/encoding";
import {
  QueryDelegatorDelegationsRequest,
  QueryDelegatorDelegationsResponse,
  QueryDelegatorUnbondingDelegationsRequest,
  QueryDelegatorUnbondingDelegationsResponse
} from "cosmjs-types/cosmos/staking/v1beta1/query";

import type { Page } from "@src/staking/staking-query";
import { formatDec, nextKeyOf, pageRequest } from "@src/staking/staking-query";

export const DELEGATOR_DELEGATIONS_PATH = "/cosmos.staking.v1beta1.Query/DelegatorDelegations";
export const DELEGATOR_UNBONDING_PATH = "/cosmos.staking.v1beta1.Query/DelegatorUnbondingDelegations";

export interface DelegatorDelegation {
  validator: string;
  shares: string;
  /** What the shares are worth, as the chain computes it. */
  amount: string;
}

export interface DelegatorUnbonding {
  validator: string;
  creationHeight: number;
  balance: string;
}

export function encodeDelegatorDelegationsRequest(delegatorAddr: string, pageKey: Uint8Array): string {
  return toHex(
    QueryDelegatorDelegationsRequest.encode(QueryDelegatorDelegationsRequest.fromPartial({ delegatorAddr, pagination: pageRequest(pageKey) })).finish()
  );
}

export function encodeDelegatorUnbondingRequest(delegatorAddr: string, pageKey: Uint8Array): string {
  return toHex(
    QueryDelegatorUnbondingDelegationsRequest.encode(
      QueryDelegatorUnbondingDelegationsRequest.fromPartial({ delegatorAddr, pagination: pageRequest(pageKey) })
    ).finish()
  );
}

export function decodeDelegatorDelegations(value: string | null): Page<DelegatorDelegation> {
  const response = QueryDelegatorDelegationsResponse.decode(value ? fromBase64(value) : new Uint8Array());
  return {
    items: response.delegationResponses.map(({ delegation, balance }) => ({
      validator: delegation.validatorAddress,
      shares: formatDec(delegation.shares),
      amount: balance.amount
    })),
    nextKey: nextKeyOf(response.pagination?.nextKey)
  };
}

export function decodeDelegatorUnbonding(value: string | null): Page<DelegatorUnbonding> {
  const response = QueryDelegatorUnbondingDelegationsResponse.decode(value ? fromBase64(value) : new Uint8Array());
  return {
    items: response.unbondingResponses.flatMap(({ validatorAddress, entries }) =>
      entries.map(({ creationHeight, balance }) => ({ validator: validatorAddress, creationHeight: Number(creationHeight), balance }))
    ),
    nextKey: nextKeyOf(response.pagination?.nextKey)
  };
}
