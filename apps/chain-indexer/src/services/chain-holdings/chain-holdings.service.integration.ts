import { fromHex, toBase64, toBech32 } from "@cosmjs/encoding";
import { BaseAccount } from "cosmjs-types/cosmos/auth/v1beta1/auth";
import { QueryAccountRequest, QueryAccountResponse } from "cosmjs-types/cosmos/auth/v1beta1/query";
import {
  QueryAllBalancesRequest,
  QueryAllBalancesResponse,
  QuerySpendableBalancesRequest,
  QuerySpendableBalancesResponse
} from "cosmjs-types/cosmos/bank/v1beta1/query";
import {
  QueryDelegationTotalRewardsRequest,
  QueryDelegationTotalRewardsResponse,
  QueryValidatorCommissionRequest,
  QueryValidatorCommissionResponse
} from "cosmjs-types/cosmos/distribution/v1beta1/query";
import {
  QueryDelegatorDelegationsRequest,
  QueryDelegatorDelegationsResponse,
  QueryDelegatorUnbondingDelegationsRequest,
  QueryDelegatorUnbondingDelegationsResponse
} from "cosmjs-types/cosmos/staking/v1beta1/query";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Blocks, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import { ChainHoldingsService } from "@src/services/chain-holdings/chain-holdings.service";

const ADDRESS = toBech32("akash", new Uint8Array(20).fill(7));
const OPERATOR = toBech32("akashvaloper", new Uint8Array(20).fill(7));
const ALPHA = { operatorAddress: "akashvaloper1alpha", moniker: "Alpha", status: "bonded", jailed: false };
const UNKNOWN = { operatorAddress: "akashvaloper1gone", moniker: null, status: null, jailed: null };
const ACCOUNT_NOT_FOUND = 22;
const VALIDATOR_NOT_FOUND = 6;
const DEC = "0".repeat(18);
const SECOND_PAGE = new Uint8Array([9]);

describe(ChainHoldingsService.name, () => {
  it("adds up everything the address holds at one block every node has reached", async () => {
    const { service, rpc } = await setup({ blocks: 5 });

    expect(await service.read(ADDRESS)).toEqual({
      height: 103,
      time: "2026-12-22T00:00:03.000Z",
      account: { type: "base", moduleName: null, vesting: null },
      tokens: [
        { denom: "uact", total: "8", available: "8", vesting: "0", delegated: "0", unbonding: "0", rewards: "0", commission: "0" },
        { denom: "uakt", total: "1311", available: "60", vesting: "40", delegated: "1100", unbonding: "50", rewards: "11", commission: "50" }
      ],
      delegations: [
        { validator: UNKNOWN, amount: "1000", rewards: [] },
        { validator: ALPHA, amount: "100", rewards: [{ denom: "uakt", amount: "11" }] }
      ],
      unbondings: [
        { validator: UNKNOWN, creationHeight: 90, completionTime: "2026-12-25T00:00:00.000Z", amount: "20" },
        { validator: ALPHA, creationHeight: 80, completionTime: "2026-12-30T00:00:00.000Z", amount: "30" }
      ]
    });
    expect(new Set([...rpc.abciQuery.mock.calls, ...rpc.abciLookup.mock.calls].map(([, , height]) => height))).toEqual(new Set([103]));
  });

  it("finds nothing for an address the chain never saw", async () => {
    const { service } = await setup({ blocks: 3, isUnused: true });

    expect(await service.read(ADDRESS)).toEqual({ height: 101, time: "2026-12-22T00:00:01.000Z", account: null, tokens: [], delegations: [], unbondings: [] });
  });

  it("has no answer until enough blocks are indexed", async () => {
    const { service, rpc } = await setup({ blocks: 2 });

    expect(await service.read(ADDRESS)).toBeNull();
    expect(rpc.abciQuery).not.toHaveBeenCalled();
  });

  async function setup(input: { blocks: number; isUnused?: boolean }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Blocks);
    await db.delete(Validators);
    await db.insert(Blocks).values(
      Array.from({ length: input.blocks }, (_, index) => ({
        height: 101 + index,
        datetime: new Date(Date.UTC(2026, 11, 22, 0, 0, 1 + index)),
        hash: Buffer.from([index]),
        proposerAddress: "AA",
        txCount: 0
      }))
    );
    await db.insert(Validators).values({ operatorAddress: "akashvaloper1alpha", moniker: "Alpha", status: "bonded" });

    const rpc = mock<RpcClientPool>();
    rpc.abciQuery.mockImplementation(async (path, data) => ({ value: input.isUnused ? null : answerQuery(path, fromHex(data)) }));
    rpc.abciLookup.mockImplementation(async (path, data, _height, absentCode) => (input.isUnused ? null : answerLookup(path, fromHex(data), absentCode)));

    return { service: new ChainHoldingsService(db, rpc), rpc };
  }

  function answerQuery(path: string, data: Uint8Array) {
    switch (path) {
      case "/cosmos.bank.v1beta1.Query/AllBalances":
        return balancesPage(QueryAllBalancesRequest.decode(data));
      case "/cosmos.bank.v1beta1.Query/SpendableBalances":
        return spendablePage(QuerySpendableBalancesRequest.decode(data));
      case "/cosmos.staking.v1beta1.Query/DelegatorDelegations":
        return delegationsPage(QueryDelegatorDelegationsRequest.decode(data));
      case "/cosmos.staking.v1beta1.Query/DelegatorUnbondingDelegations":
        return unbondingsPage(QueryDelegatorUnbondingDelegationsRequest.decode(data));
      case "/cosmos.distribution.v1beta1.Query/DelegationTotalRewards":
        expect(QueryDelegationTotalRewardsRequest.decode(data).delegatorAddress).toBe(ADDRESS);
        return rewards();
      default:
        throw new Error(`Unexpected query ${path}`);
    }
  }

  function answerLookup(path: string, data: Uint8Array, absentCode: number) {
    if (path === "/cosmos.auth.v1beta1.Query/Account") {
      expect(QueryAccountRequest.decode(data).address).toBe(ADDRESS);
      expect(absentCode).toBe(ACCOUNT_NOT_FOUND);
      const account = { typeUrl: BaseAccount.typeUrl, value: BaseAccount.encode(BaseAccount.fromPartial({ address: ADDRESS })).finish() };
      return toBase64(QueryAccountResponse.encode({ account }).finish());
    }

    expect(path).toBe("/cosmos.distribution.v1beta1.Query/ValidatorCommission");
    expect(QueryValidatorCommissionRequest.decode(data).validatorAddress).toBe(OPERATOR);
    expect(absentCode).toBe(VALIDATOR_NOT_FOUND);
    const commission = { commission: [{ denom: "uakt", amount: `50${DEC}` }] };
    return toBase64(QueryValidatorCommissionResponse.encode(QueryValidatorCommissionResponse.fromPartial({ commission })).finish());
  }

  function balancesPage({ address, pagination }: QueryAllBalancesRequest) {
    expect(address).toBe(ADDRESS);
    const page = isFirstPage(pagination?.key)
      ? { balances: [{ denom: "uact", amount: "8" }], pagination: { nextKey: SECOND_PAGE } }
      : { balances: [{ denom: "uakt", amount: "100" }] };
    return toBase64(QueryAllBalancesResponse.encode(QueryAllBalancesResponse.fromPartial(page)).finish());
  }

  function spendablePage({ address, pagination }: QuerySpendableBalancesRequest) {
    expect(address).toBe(ADDRESS);
    const page = isFirstPage(pagination?.key)
      ? { balances: [{ denom: "uact", amount: "8" }], pagination: { nextKey: SECOND_PAGE } }
      : { balances: [{ denom: "uakt", amount: "60" }] };
    return toBase64(QuerySpendableBalancesResponse.encode(QuerySpendableBalancesResponse.fromPartial(page)).finish());
  }

  function delegationsPage({ delegatorAddr, pagination }: QueryDelegatorDelegationsRequest) {
    expect(delegatorAddr).toBe(ADDRESS);
    const page = isFirstPage(pagination?.key)
      ? { delegationResponses: [delegation("akashvaloper1alpha", "100")], pagination: { nextKey: SECOND_PAGE } }
      : { delegationResponses: [delegation("akashvaloper1gone", "1000")] };
    return toBase64(QueryDelegatorDelegationsResponse.encode(QueryDelegatorDelegationsResponse.fromPartial(page)).finish());
  }

  function unbondingsPage({ delegatorAddr, pagination }: QueryDelegatorUnbondingDelegationsRequest) {
    expect(delegatorAddr).toBe(ADDRESS);
    const page = isFirstPage(pagination?.key)
      ? { unbondingResponses: [unbonding("akashvaloper1alpha", 80, "2026-12-30T00:00:00Z", "30")], pagination: { nextKey: SECOND_PAGE } }
      : { unbondingResponses: [unbonding("akashvaloper1gone", 90, "2026-12-25T00:00:00Z", "20")] };
    return toBase64(QueryDelegatorUnbondingDelegationsResponse.encode(QueryDelegatorUnbondingDelegationsResponse.fromPartial(page)).finish());
  }

  function rewards() {
    const answer = { rewards: [{ validatorAddress: "akashvaloper1alpha", reward: [{ denom: "uakt", amount: `11${"9".repeat(18)}` }] }] };
    return toBase64(QueryDelegationTotalRewardsResponse.encode(QueryDelegationTotalRewardsResponse.fromPartial(answer)).finish());
  }

  function delegation(validatorAddress: string, amount: string) {
    return { delegation: { delegatorAddress: ADDRESS, validatorAddress, shares: "1" }, balance: { denom: "uakt", amount } };
  }

  function unbonding(validatorAddress: string, creationHeight: number, completionTime: string, balance: string) {
    const seconds = BigInt(Date.parse(completionTime) / 1000);
    return {
      delegatorAddress: ADDRESS,
      validatorAddress,
      entries: [{ creationHeight: BigInt(creationHeight), completionTime: { seconds }, initialBalance: "99", balance }]
    };
  }

  function isFirstPage(key: Uint8Array | undefined) {
    return !key?.length;
  }
});
