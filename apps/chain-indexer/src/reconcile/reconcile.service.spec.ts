import { toBase64 } from "@cosmjs/encoding";
import { QueryAllBalancesResponse, QueryTotalSupplyResponse } from "cosmjs-types/cosmos/bank/v1beta1/query";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { IndexerState } from "@src/db/schema";
import { UNTRACKED_ACCOUNT_ADDRESSES } from "@src/pipeline/balance/module-address-registry";
import type { ChainDatabase } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import { ALL_BALANCES_PATH } from "@src/reconcile/bank-query";
import { ReconcileService } from "@src/reconcile/reconcile.service";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

const coin = (denom: string, amount: string) => ({ denom, amount });

describe(ReconcileService.name, () => {
  it("returns true when every sampled account and the total supply match the chain", async () => {
    const { service, abciQuery } = setup({
      checkpoint: 100,
      balanceRows: [{ address: "akash1a", denom: "uakt", amount: "100" }],
      chainBalances: { akash1a: [coin("uakt", "100")] },
      chainSupply: [coin("uakt", "100")]
    });

    await expect(service.reconcile()).resolves.toBe(true);
    expect(abciQuery.mock.calls.every(call => call[2] === 100)).toBe(true);
  });

  it("returns false without querying the chain while the balance module is under replay", async () => {
    const { service, abciQuery, logger } = setup({
      checkpoint: 100,
      balanceRows: [{ address: "akash1a", denom: "uakt", amount: "100" }],
      chainBalances: { akash1a: [coin("uakt", "100")] },
      chainSupply: [coin("uakt", "100")],
      underReplay: ["balance"]
    });

    await expect(service.reconcile()).resolves.toBe(false);
    expect(abciQuery).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "RECONCILE_MODULE_UNDER_REPLAY", module: "balance" }));
  });

  it("returns false when a sampled account balance disagrees with the chain", async () => {
    const { service } = setup({
      checkpoint: 100,
      balanceRows: [{ address: "akash1a", denom: "uakt", amount: "100" }],
      chainBalances: { akash1a: [coin("uakt", "90")] },
      chainSupply: [coin("uakt", "100")]
    });

    await expect(service.reconcile()).resolves.toBe(false);
  });

  it("returns false when the total supply disagrees with the ledger", async () => {
    const { service } = setup({
      checkpoint: 100,
      balanceRows: [{ address: "akash1a", denom: "uakt", amount: "100" }],
      chainBalances: { akash1a: [coin("uakt", "100")] },
      chainSupply: [coin("uakt", "999")]
    });

    await expect(service.reconcile()).resolves.toBe(false);
  });

  it("counts the untracked system accounts' chain balances toward the total supply", async () => {
    const [untrackedAddress] = [...UNTRACKED_ACCOUNT_ADDRESSES];
    const { service } = setup({
      checkpoint: 100,
      balanceRows: [{ address: "akash1a", denom: "uakt", amount: "100" }],
      chainBalances: { akash1a: [coin("uakt", "100")], [untrackedAddress]: [coin("uakt", "40")] },
      chainSupply: [coin("uakt", "140")]
    });

    await expect(service.reconcile()).resolves.toBe(true);
  });

  it("returns false when there is no sync checkpoint to reconcile against", async () => {
    const { service } = setup({ checkpoint: undefined, balanceRows: [], chainBalances: {}, chainSupply: [] });

    await expect(service.reconcile()).resolves.toBe(false);
  });

  it("fails fast on a non-integer sample size instead of silently checking nothing", async () => {
    const { service, abciQuery } = setup({
      checkpoint: 100,
      balanceRows: [{ address: "akash1a", denom: "uakt", amount: "100" }],
      chainBalances: { akash1a: [coin("uakt", "100")] },
      chainSupply: [coin("uakt", "100")]
    });

    await expect(service.reconcile({ sampleSize: NaN })).resolves.toBe(false);
    expect(abciQuery).not.toHaveBeenCalled();
  });

  it("reads the checkpoint height, the replay markers and the ledger balances from one repeatable-read snapshot", async () => {
    const { service, transaction, baseSelect, txSelect } = setup({
      checkpoint: 100,
      balanceRows: [{ address: "akash1a", denom: "uakt", amount: "100" }],
      chainBalances: { akash1a: [coin("uakt", "100")] },
      chainSupply: [coin("uakt", "100")]
    });

    await service.reconcile();

    expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "repeatable read", accessMode: "read only" });
    expect(baseSelect).not.toHaveBeenCalled();
    expect(txSelect).toHaveBeenCalledTimes(3);
  });

  it("caps concurrent balance queries instead of issuing them one at a time", async () => {
    const balanceRows = Array.from({ length: 25 }, (_, index) => ({ address: `akash1a${index}`, denom: "uakt", amount: "100" }));
    const chainBalances = Object.fromEntries(balanceRows.map(row => [row.address, [coin("uakt", "100")]]));
    const { service, maxInFlight } = setup({ checkpoint: 100, balanceRows, chainBalances, chainSupply: [coin("uakt", "2500")] });

    await service.reconcile();

    expect(maxInFlight()).toBeGreaterThan(1);
    expect(maxInFlight()).toBeLessThan(balanceRows.length);
  });

  function setup(input: {
    checkpoint: number | undefined;
    balanceRows: { address: string; denom: string; amount: string }[];
    chainBalances: Record<string, { denom: string; amount: string }[]>;
    chainSupply: { denom: string; amount: string }[];
    underReplay?: string[];
  }) {
    const buildSelect = () => ({
      from: (table: unknown) => {
        if (table === IndexerState) {
          return {
            where: (condition: unknown) => {
              if (new PgDialect().sqlToQuery(condition as SQL).params.includes("replay:%")) {
                return Promise.resolve((input.underReplay ?? []).map(module => ({ stream: `replay:${module}`, lastHeight: 1 })));
              }
              return Promise.resolve(input.checkpoint === undefined ? [] : [{ lastHeight: input.checkpoint }]);
            }
          };
        }
        return { innerJoin: () => Promise.resolve(input.balanceRows) };
      }
    });

    const baseSelect = vi.fn(buildSelect);
    const txSelect = vi.fn(buildSelect);
    const transaction = vi.fn(async (callback: (tx: unknown) => unknown) => callback({ select: txSelect }));
    const dbFake = { select: baseSelect, transaction };

    let inFlight = 0;
    let maxInFlight = 0;
    const rpc = mock<RpcClientPool>();
    rpc.abciQuery.mockImplementation(async (path, dataHex) => {
      if (path === ALL_BALANCES_PATH) {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        inFlight--;
        const address = Object.keys(input.chainBalances).find(candidate => Buffer.from(dataHex, "hex").toString("utf8").includes(candidate));
        return { value: toBase64(QueryAllBalancesResponse.encode({ balances: input.chainBalances[address ?? ""] ?? [], pagination: undefined }).finish()) };
      }
      return { value: toBase64(QueryTotalSupplyResponse.encode({ supply: input.chainSupply, pagination: undefined }).finish()) };
    });

    const logger = mock<LoggerService>();
    const service = new ReconcileService(dbFake as unknown as ChainDatabase, rpc, logger);
    return { service, abciQuery: rpc.abciQuery, transaction, baseSelect, txSelect, logger, maxInFlight: () => maxInFlight };
  }
});
