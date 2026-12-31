import { fromHex, toBase64 } from "@cosmjs/encoding";
import {
  QueryDelegatorDelegationsRequest,
  QueryDelegatorDelegationsResponse,
  QueryDelegatorUnbondingDelegationsRequest,
  QueryDelegatorUnbondingDelegationsResponse
} from "cosmjs-types/cosmos/staking/v1beta1/query";
import { describe, expect, it } from "vitest";

import {
  decodeDelegatorDelegations,
  decodeDelegatorUnbonding,
  encodeDelegatorDelegationsRequest,
  encodeDelegatorUnbondingRequest
} from "@src/staking/delegator-query";

const DELEGATOR = "akash1delegator";
const VALIDATOR = "akashvaloper1alpha";
const PAGE_KEY = new Uint8Array([7]);

describe("delegator-query", () => {
  it("asks for one page of a delegator's delegations and unbonding entries", () => {
    const delegations = QueryDelegatorDelegationsRequest.decode(fromHex(encodeDelegatorDelegationsRequest(DELEGATOR, PAGE_KEY)));
    const unbonding = QueryDelegatorUnbondingDelegationsRequest.decode(fromHex(encodeDelegatorUnbondingRequest(DELEGATOR, PAGE_KEY)));

    expect(delegations).toMatchObject({ delegatorAddr: DELEGATOR, pagination: { key: PAGE_KEY } });
    expect(unbonding).toMatchObject({ delegatorAddr: DELEGATOR, pagination: { key: PAGE_KEY } });
  });

  it("reads each delegation's shares and what they are worth", () => {
    const value = toBase64(
      QueryDelegatorDelegationsResponse.encode(
        QueryDelegatorDelegationsResponse.fromPartial({
          delegationResponses: [
            {
              delegation: { delegatorAddress: DELEGATOR, validatorAddress: VALIDATOR, shares: "1500000000000000000" },
              balance: { denom: "uakt", amount: "1" }
            }
          ],
          pagination: { nextKey: PAGE_KEY }
        })
      ).finish()
    );

    expect(decodeDelegatorDelegations(value)).toEqual({ items: [{ validator: VALIDATOR, shares: "1.500000000000000000", amount: "1" }], nextKey: PAGE_KEY });
  });

  it("lists every entry of every validator the stake is leaving", () => {
    const value = toBase64(
      QueryDelegatorUnbondingDelegationsResponse.encode(
        QueryDelegatorUnbondingDelegationsResponse.fromPartial({
          unbondingResponses: [
            {
              delegatorAddress: DELEGATOR,
              validatorAddress: VALIDATOR,
              entries: [
                { creationHeight: 90n, balance: "450" },
                { creationHeight: 91n, balance: "20" }
              ]
            }
          ]
        })
      ).finish()
    );

    expect(decodeDelegatorUnbonding(value)).toEqual({
      items: [
        { validator: VALIDATOR, creationHeight: 90, balance: "450" },
        { validator: VALIDATOR, creationHeight: 91, balance: "20" }
      ],
      nextKey: null
    });
  });

  it("reads an empty answer as nothing staked", () => {
    expect(decodeDelegatorDelegations(null)).toEqual({ items: [], nextKey: null });
    expect(decodeDelegatorUnbonding(null)).toEqual({ items: [], nextKey: null });
  });
});
