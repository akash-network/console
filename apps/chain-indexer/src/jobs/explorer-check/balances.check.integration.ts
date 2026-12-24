import { fromHex, toBase64 } from "@cosmjs/encoding";
import { QueryAllBalancesRequest, QueryAllBalancesResponse } from "cosmjs-types/cosmos/bank/v1beta1/query";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { AccountBalances, Accounts, BalanceChanges, IndexerState } from "@src/db/schema";
import { BalancesCheck } from "@src/jobs/explorer-check/balances.check";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import { UNTRACKED_ACCOUNT_ADDRESSES } from "@src/pipeline/balance/module-address-registry";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcAbciQueryResult } from "@src/rpc/rpc-types";
import { AddressHoldingsService } from "@src/services/address-holdings/address-holdings.service";

const HEIGHT = 5_000;
const ALICE = "akash1alice";
const BOB = "akash1bob";
const [FEE_COLLECTOR] = UNTRACKED_ACCOUNT_ADDRESSES;

type Balances = Record<string, Record<string, string>>;

describe(BalancesCheck.name, () => {
  it("compares the accounts' balances with the chain's at the height the index reached", async () => {
    const balances = { [ALICE]: { uakt: "5", uact: "7" }, [BOB]: { uakt: "1" } };
    const { check, rpc, signal } = await setup({ index: balances, chain: balances });

    expect(await check.run(signal)).toEqual({ status: "compared", height: HEIGHT, compared: 2, differences: [] });
    expect(new Set(rpc.abciQuery.mock.calls.map(([, , height]) => height))).toEqual(new Set([HEIGHT]));
  });

  it("finds an amount that differs, a token the index misses and one the chain no longer holds", async () => {
    const { check, signal } = await setup({
      index: { [ALICE]: { uakt: "5", uact: "7" }, [BOB]: { uakt: "1" } },
      chain: { [ALICE]: { uakt: "6", "ibc/AB": "3" }, [BOB]: { uakt: "1" } }
    });

    const outcome = await check.run(signal);

    expect(outcome).toMatchObject({
      compared: 2,
      differences: expect.arrayContaining([
        { subject: ALICE, field: "uakt", chain: "6", index: "5" },
        { subject: ALICE, field: "uact", chain: null, index: "7" },
        { subject: ALICE, field: "ibc/AB", chain: "3", index: null }
      ])
    });
  });

  it("samples an account whose balance changed lately though it is not among the largest", async () => {
    const richer = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`akash1rich${index}`, { uakt: String(1_000 + index) }]));
    const { check, rpc, signal } = await setup({
      index: { ...richer, [ALICE]: { uakt: "0" } },
      chain: { ...richer, [ALICE]: { uakt: "4" } },
      changedAt: { [ALICE]: HEIGHT - 999 },
      spareAccountIds: 2_000_000_000
    });

    const outcome = await check.run(signal);

    expect(outcome).toMatchObject({ compared: 51, differences: [{ subject: ALICE, field: "uakt", chain: "4", index: null }] });
    expect(rpc.abciQuery).toHaveBeenCalledTimes(51);
  });

  it("samples accounts that are neither large nor changed lately", async () => {
    const { check, signal } = await setup({ index: { [ALICE]: { uact: "3" } }, chain: { [ALICE]: { uact: "3" } }, changedAt: { [ALICE]: HEIGHT - 1_000 } });

    expect(await check.run(signal)).toMatchObject({ compared: 1, differences: [] });
  });

  it("leaves out the module accounts that get no balances", async () => {
    const { check, signal } = await setup({
      index: { [FEE_COLLECTOR]: { uakt: "0" }, [ALICE]: { uakt: "5" } },
      chain: { [FEE_COLLECTOR]: { uakt: "9" }, [ALICE]: { uakt: "5" } }
    });

    expect(await check.run(signal)).toMatchObject({ compared: 1, differences: [] });
  });

  it("waits while a replay rebuilds the balances", async () => {
    const { check, db, rpc, signal } = await setup({ index: { [ALICE]: { uakt: "5" } }, chain: {} });
    await db.insert(IndexerState).values({ stream: "replay:balance", lastHeight: 10, updatedAt: new Date() });

    expect(await check.run(signal)).toEqual({ status: "skipped", reason: "under-replay" });
    expect(rpc.abciQuery).not.toHaveBeenCalled();
  });

  it("waits for the index to reach a first height", async () => {
    const { check, db, signal } = await setup({ index: { [ALICE]: { uakt: "5" } }, chain: {} });
    await db.delete(IndexerState);

    expect(await check.run(signal)).toEqual({ status: "skipped", reason: "no-checkpoint" });
  });

  async function setup(input: { index: Balances; chain: Balances; changedAt?: Record<string, number>; spareAccountIds?: number }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(BalanceChanges);
    await db.delete(AccountBalances);
    await db.delete(Accounts);

    await db.insert(IndexerState).values({ stream: "sync", lastHeight: HEIGHT, updatedAt: new Date() });
    const ids = new Map<string, number>();
    for (const [position, address] of Object.keys(input.index).entries()) {
      ids.set(address, position + 1);
    }
    await db.insert(Accounts).values([...ids].map(([address, id]) => ({ id, address })));
    if (input.spareAccountIds) await db.insert(Accounts).values({ id: input.spareAccountIds, address: "akash1last" });
    await db
      .insert(AccountBalances)
      .values(
        Object.entries(input.index).flatMap(([address, coins]) =>
          Object.entries(coins).map(([denom, amount]) => ({ accountId: ids.get(address)!, denom, amount }))
        )
      );
    for (const [eventIndex, [address, height]] of Object.entries(input.changedAt ?? {}).entries()) {
      await db
        .insert(BalanceChanges)
        .values({ accountId: ids.get(address)!, denom: "uakt", delta: "1", balanceAfter: "1", reason: "transfer", height, eventIndex });
    }

    const rpc = mock<RpcClientPool>();
    rpc.abciQuery.mockImplementation(async (_path, request) => {
      const { address } = QueryAllBalancesRequest.decode(fromHex(request));
      const balances = Object.entries(input.chain[address] ?? {}).map(([denom, amount]) => ({ denom, amount }));
      return mock<RpcAbciQueryResult["response"]>({
        value: toBase64(QueryAllBalancesResponse.encode(QueryAllBalancesResponse.fromPartial({ balances })).finish())
      });
    });

    const check = new BalancesCheck(db, new ChainStateReader(rpc, mock<LoggerService>()), new AddressHoldingsService(db));
    return { check, db, rpc, signal: new AbortController().signal };
  }
});
