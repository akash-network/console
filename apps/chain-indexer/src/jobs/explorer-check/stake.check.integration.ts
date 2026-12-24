import { fromHex, toBase64 } from "@cosmjs/encoding";
import {
  QueryDelegatorDelegationsRequest,
  QueryDelegatorDelegationsResponse,
  QueryDelegatorUnbondingDelegationsRequest,
  QueryDelegatorUnbondingDelegationsResponse
} from "cosmjs-types/cosmos/staking/v1beta1/query";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Accounts, Delegations, IndexerState, UnbondingDelegations, Validators } from "@src/db/schema";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import { StakeCheck } from "@src/jobs/explorer-check/stake.check";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcAbciQueryResult } from "@src/rpc/rpc-types";
import { AddressHoldingsService } from "@src/services/address-holdings/address-holdings.service";
import { DELEGATOR_DELEGATIONS_PATH } from "@src/staking/delegator-query";

const SNAPSHOT_HEIGHT = 4_000;
const STAKER = "akash1staker";
const LEAVER = "akash1leaver";
const VALIDATOR = "akashvaloper1alpha";

interface ChainStake {
  delegations?: Record<string, { shares: string; amount: string }>;
  unbondings?: Record<string, { creationHeight: number; balance: string }>;
}

const CHAIN_AS_INDEXED = {
  delegations: { [STAKER]: { shares: "100000000000000000000", amount: "66" } },
  unbondings: { [LEAVER]: { creationHeight: 90, balance: "450" } }
};

describe(StakeCheck.name, () => {
  it("compares what delegators stake and take out with the chain at the height of the staking snapshot", async () => {
    const { check, rpc, signal } = await setup({ chain: CHAIN_AS_INDEXED });

    expect(await check.run(signal)).toEqual({ status: "compared", height: SNAPSHOT_HEIGHT, compared: 2, differences: [] });
    expect(new Set(rpc.abciQuery.mock.calls.map(([, , height]) => height))).toEqual(new Set([SNAPSHOT_HEIGHT]));
  });

  it("finds shares and a worth that differ", async () => {
    const { check, signal } = await setup({ chain: { ...CHAIN_AS_INDEXED, delegations: { [STAKER]: { shares: "90000000000000000000", amount: "60" } } } });

    expect(await check.run(signal)).toMatchObject({
      differences: [
        { subject: STAKER, field: `shares ${VALIDATOR}`, chain: "90.000000000000000000", index: "100.000000000000000000" },
        { subject: STAKER, field: `staked ${VALIDATOR}`, chain: "60", index: "66" }
      ]
    });
  });

  it("finds an unbonding entry the chain has already paid out", async () => {
    const { check, signal } = await setup({ chain: { delegations: CHAIN_AS_INDEXED.delegations } });

    expect(await check.run(signal)).toMatchObject({ differences: [{ subject: LEAVER, field: `unbonding ${VALIDATOR} 90`, chain: null, index: "450" }] });
  });

  it("finds a stake whose worth the index cannot tell because it does not know the validator", async () => {
    const { check, db, signal } = await setup({ chain: CHAIN_AS_INDEXED });
    await db.delete(Validators);

    expect(await check.run(signal)).toMatchObject({ differences: [{ subject: STAKER, field: `staked ${VALIDATOR}`, chain: "66", index: "unknown" }] });
  });

  it("waits for a first staking snapshot, whatever height the blocks have reached", async () => {
    const { check, db, rpc, signal } = await setup({ chain: CHAIN_AS_INDEXED });
    await db.delete(IndexerState);
    await db.insert(IndexerState).values({ stream: "sync", lastHeight: 9_000, updatedAt: new Date() });

    expect(await check.run(signal)).toEqual({ status: "skipped", reason: "no-checkpoint" });
    expect(rpc.abciQuery).not.toHaveBeenCalled();
  });

  it("waits while a replay rebuilds the staking data, but not for one of the balances", async () => {
    const { check, db, signal } = await setup({ chain: CHAIN_AS_INDEXED });

    await db.insert(IndexerState).values({ stream: "replay:balance", lastHeight: 10, updatedAt: new Date() });
    expect(await check.run(signal)).toMatchObject({ status: "compared" });

    await db.insert(IndexerState).values({ stream: "replay:staking", lastHeight: 10, updatedAt: new Date() });
    expect(await check.run(signal)).toEqual({ status: "skipped", reason: "under-replay" });
  });

  async function setup(input: { chain: ChainStake }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(UnbondingDelegations);
    await db.delete(Delegations);
    await db.delete(Validators);
    await db.delete(Accounts);

    await db.insert(IndexerState).values({ stream: "staking-snapshot", lastHeight: SNAPSHOT_HEIGHT, updatedAt: new Date() });
    await db.insert(Validators).values({ operatorAddress: VALIDATOR, tokens: "200", delegatorShares: "300" });
    const [staker, leaver] = await db
      .insert(Accounts)
      .values([{ address: STAKER }, { address: LEAVER }, { address: "akash1neither" }])
      .returning();
    await db.insert(Delegations).values({ delegatorAccountId: staker.id, validatorOperatorAddress: VALIDATOR, shares: "100" });
    await db.insert(UnbondingDelegations).values({
      delegatorAccountId: leaver.id,
      validatorOperatorAddress: VALIDATOR,
      creationHeight: 90,
      completionTime: new Date("2026-12-30T00:00:00Z"),
      initialBalance: "500",
      balance: "450"
    });

    const rpc = mock<RpcClientPool>();
    rpc.abciQuery.mockImplementation(async (path, request) =>
      mock<RpcAbciQueryResult["response"]>({
        value: path === DELEGATOR_DELEGATIONS_PATH ? delegationsAnswer(input.chain, request) : unbondingsAnswer(input.chain, request)
      })
    );

    const check = new StakeCheck(db, new ChainStateReader(rpc, mock<LoggerService>()), new AddressHoldingsService(db));
    return { check, db, rpc, signal: new AbortController().signal };
  }
});

function delegationsAnswer(chain: ChainStake, request: string): string {
  const { delegatorAddr } = QueryDelegatorDelegationsRequest.decode(fromHex(request));
  const delegation = chain.delegations?.[delegatorAddr];
  const delegationResponses = delegation
    ? [
        {
          delegation: { delegatorAddress: delegatorAddr, validatorAddress: VALIDATOR, shares: delegation.shares },
          balance: { denom: "uakt", amount: delegation.amount }
        }
      ]
    : [];
  return toBase64(QueryDelegatorDelegationsResponse.encode(QueryDelegatorDelegationsResponse.fromPartial({ delegationResponses })).finish());
}

function unbondingsAnswer(chain: ChainStake, request: string): string {
  const { delegatorAddr } = QueryDelegatorUnbondingDelegationsRequest.decode(fromHex(request));
  const entry = chain.unbondings?.[delegatorAddr];
  const unbondingResponses = entry
    ? [
        {
          delegatorAddress: delegatorAddr,
          validatorAddress: VALIDATOR,
          entries: [{ creationHeight: BigInt(entry.creationHeight), balance: entry.balance }]
        }
      ]
    : [];
  return toBase64(QueryDelegatorUnbondingDelegationsResponse.encode(QueryDelegatorUnbondingDelegationsResponse.fromPartial({ unbondingResponses })).finish());
}
