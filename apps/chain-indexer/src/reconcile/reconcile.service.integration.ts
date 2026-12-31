import { fromHex, toBase64 } from "@cosmjs/encoding";
import { QueryAllBalancesRequest, QueryAllBalancesResponse, QueryTotalSupplyResponse } from "cosmjs-types/cosmos/bank/v1beta1/query";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { AccountBalances, Accounts, BalanceChanges, IndexerState } from "@src/db/schema";
import { UNTRACKED_ACCOUNT_ADDRESSES } from "@src/pipeline/balance/module-address-registry";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import { ALL_BALANCES_PATH } from "@src/reconcile/bank-query";
import { ReconcileService } from "@src/reconcile/reconcile.service";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcAbciQueryResult } from "@src/rpc/rpc-types";

const HEIGHT = 5_000;
const ALICE = "akash1alice";
const BOB = "akash1bob";
const CAROL = "akash1carol";
const [UNTRACKED] = UNTRACKED_ACCOUNT_ADDRESSES;

type Coins = Record<string, string>;
type Balances = Record<string, Coins>;

describe(ReconcileService.name, () => {
  it("agrees when the sampled accounts and the supply of every token match the chain at the checkpoint", async () => {
    const balances = { [ALICE]: { uakt: "100", uact: "7" }, [BOB]: { uakt: "50" } };
    const { service, rpc, logger } = await setup({ ledger: balances, chain: balances, supply: { uakt: "150", uact: "7" } });

    expect(await service.reconcile()).toBe(true);
    expect(new Set(rpc.abciQuery.mock.calls.map(([, , height]) => height))).toEqual(new Set([HEIGHT]));
    expect(logger.info).toHaveBeenCalledWith({ event: "RECONCILE_START", height: HEIGHT, accounts: 2, sampled: 2 });
    expect(logger.info).toHaveBeenCalledWith({ event: "RECONCILE_OK", height: HEIGHT, mismatches: 0 });
  });

  it("reports the account whose balance differs from the chain's", async () => {
    const { service, logger } = await setup({
      ledger: { [ALICE]: { uakt: "100" }, [BOB]: { uakt: "50" } },
      chain: { [ALICE]: { uakt: "90" }, [BOB]: { uakt: "50" } },
      supply: { uakt: "150" }
    });

    expect(await service.reconcile()).toBe(false);
    expect(logger.error).toHaveBeenCalledWith({
      event: "RECONCILE_ACCOUNT_MISMATCH",
      address: ALICE,
      diffs: [{ denom: "uakt", expected: "90", actual: "100" }]
    });
    expect(logger.error).toHaveBeenCalledWith({ event: "RECONCILE_FAILED", height: HEIGHT, mismatches: 1 });
  });

  it("reports the token whose supply differs from the ledger's total, counting the accounts it does not sample", async () => {
    const balances = { [ALICE]: { uakt: "100" }, [BOB]: { uakt: "50" } };
    const { service, logger } = await setup({ ledger: balances, chain: balances, supply: { uakt: "151" } });

    expect(await service.reconcile({ sampleSize: 1 })).toBe(false);
    expect(logger.error).toHaveBeenCalledWith({ event: "RECONCILE_SUPPLY_MISMATCH", diffs: [{ denom: "uakt", expected: "151", actual: "150" }] });
  });

  it("counts an account that differs and a supply that differs as two mismatches", async () => {
    const { service, logger } = await setup({ ledger: { [ALICE]: { uakt: "100" } }, chain: { [ALICE]: { uakt: "90" } }, supply: { uakt: "90" } });

    expect(await service.reconcile()).toBe(false);
    expect(logger.error).toHaveBeenCalledWith({ event: "RECONCILE_FAILED", height: HEIGHT, mismatches: 2 });
  });

  it("reads the checkpoint and the ledger from one snapshot, so a block committed in between cannot fake a difference", async () => {
    const { service, db } = await setup({ ledger: { [ALICE]: { uakt: "1" } }, chain: { [ALICE]: { uakt: "1" } }, supply: { uakt: "1" } });
    const transaction = vi.spyOn(db, "transaction");
    const readOutsideTransaction = vi.spyOn(db, "select");

    expect(await service.reconcile()).toBe(true);
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { isolationLevel: "repeatable read", accessMode: "read only" });
    expect(readOutsideTransaction).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("adds up amounts that do not fit in a double", async () => {
    const balances = { [ALICE]: { uakt: "9007199254740993" }, [BOB]: { uakt: "9007199254740992" } };
    const { service } = await setup({ ledger: balances, chain: balances, supply: { uakt: "18014398509481985" } });

    expect(await service.reconcile()).toBe(true);
  });

  it("counts what the untracked system accounts hold on chain toward the supply", async () => {
    const { service } = await setup({
      ledger: { [ALICE]: { uakt: "100" } },
      chain: { [ALICE]: { uakt: "100" }, [UNTRACKED]: { uakt: "40" } },
      supply: { uakt: "140" }
    });

    expect(await service.reconcile()).toBe(true);
  });

  it("samples the accounts that hold the most over all their tokens", async () => {
    const balances = { [ALICE]: { uakt: "9" }, [BOB]: { uakt: "60", uact: "60" }, [CAROL]: { uakt: "100" } };
    const { service, sampledAddresses } = await setup({ ledger: balances, chain: balances, supply: { uakt: "169", uact: "60" } });

    expect(await service.reconcile({ sampleSize: 2 })).toBe(true);
    expect(sampledAddresses()).toEqual([BOB, CAROL]);
  });

  it("asks the chain about several accounts at a time, but not about all at once", async () => {
    const balances = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`akash1a${index}`, { uakt: "100" }]));
    const { service, maxInFlight } = await setup({ ledger: balances, chain: balances, supply: { uakt: "2500" } });

    expect(await service.reconcile()).toBe(true);
    expect(maxInFlight()).toBe(10);
  });

  it("waits while a replay rebuilds the balances", async () => {
    const { service, db, rpc, logger } = await setup({ ledger: { [ALICE]: { uakt: "1" } }, chain: {}, supply: {} });
    await db.insert(IndexerState).values({ stream: "replay:balance", lastHeight: 10, updatedAt: new Date() });

    expect(await service.reconcile()).toBe(false);
    expect(rpc.abciQuery).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith({ event: "RECONCILE_MODULE_UNDER_REPLAY", module: "balance", height: HEIGHT });
  });

  it("has nothing to compare before the index reaches a first height", async () => {
    const { service, db, rpc, logger } = await setup({ ledger: { [ALICE]: { uakt: "1" } }, chain: {}, supply: {} });
    await db.delete(IndexerState);

    expect(await service.reconcile()).toBe(false);
    expect(rpc.abciQuery).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith({ event: "RECONCILE_NO_CHECKPOINT" });
  });

  it.each([NaN, 0, 1.5])("refuses a sample size of %s instead of silently checking nothing", async sampleSize => {
    const { service, rpc, logger } = await setup({ ledger: { [ALICE]: { uakt: "1" } }, chain: {}, supply: {} });

    expect(await service.reconcile({ sampleSize })).toBe(false);
    expect(rpc.abciQuery).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith({ event: "RECONCILE_INVALID_SAMPLE_SIZE", sampleSize });
  });

  async function setup(input: { ledger: Balances; chain: Balances; supply: Coins }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(BalanceChanges);
    await db.delete(AccountBalances);
    await db.delete(Accounts);

    await db.insert(IndexerState).values({ stream: "sync", lastHeight: HEIGHT, updatedAt: new Date() });
    const accounts = Object.keys(input.ledger).map((address, index) => ({ id: index + 1, address }));
    await db.insert(Accounts).values(accounts);
    await db.insert(AccountBalances).values(accounts.flatMap(({ id, address }) => toCoins(input.ledger[address]).map(coin => ({ accountId: id, ...coin }))));

    let inFlight = 0;
    let maxInFlight = 0;
    const asked: string[] = [];
    const rpc = mock<RpcClientPool>();
    rpc.abciQuery.mockImplementation(async (path, request) => {
      if (path !== ALL_BALANCES_PATH) {
        return answer(QueryTotalSupplyResponse.encode(QueryTotalSupplyResponse.fromPartial({ supply: toCoins(input.supply) })).finish());
      }
      const { address } = QueryAllBalancesRequest.decode(fromHex(request));
      asked.push(address);
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      await Promise.resolve();
      inFlight--;
      return answer(QueryAllBalancesResponse.encode(QueryAllBalancesResponse.fromPartial({ balances: toCoins(input.chain[address] ?? {}) })).finish());
    });

    const logger = mock<LoggerService>();
    const service = new ReconcileService(db, rpc, logger);
    const sampledAddresses = () => asked.filter(address => !UNTRACKED_ACCOUNT_ADDRESSES.has(address)).sort();
    return { service, db, rpc, logger, sampledAddresses, maxInFlight: () => maxInFlight };
  }

  function toCoins(coins: Coins) {
    return Object.entries(coins).map(([denom, amount]) => ({ denom, amount }));
  }

  function answer(value: Uint8Array) {
    return mock<RpcAbciQueryResult["response"]>({ value: toBase64(value) });
  }
});
