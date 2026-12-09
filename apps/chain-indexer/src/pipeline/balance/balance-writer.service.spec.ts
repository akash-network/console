import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BulkInserter } from "@src/db/bulk-inserter.service";
import { BalanceChanges } from "@src/db/schema";
import type { ResolvedBalanceChange } from "@src/pipeline/balance/balance-writer.service";
import { BalanceWriter } from "@src/pipeline/balance/balance-writer.service";
import type { ChainTransaction } from "@src/providers/db.provider";

describe(BalanceWriter.name, () => {
  it("computes each ledger entry's running balance from the ledger baseline", async () => {
    const { writer, tx, balanceChangeRows } = setup({ baseline: [{ accountId: 1, denom: "uakt", balanceAfter: "100" }] });

    await writer.write(tx, [change({ accountId: 1, delta: 50n, eventIndex: 0 }), change({ accountId: 1, delta: -30n, eventIndex: 1 })]);

    expect(balanceChangeRows().map(row => row.balanceAfter)).toEqual(["150", "120"]);
  });

  it("seeds the running balance from zero for an account with no prior ledger history", async () => {
    const { writer, tx, balanceChangeRows } = setup();

    await writer.write(tx, [change({ accountId: 2, delta: 10n, eventIndex: 0 })]);

    expect(balanceChangeRows().map(row => row.balanceAfter)).toEqual(["10"]);
  });

  it("carries the running balance across non-adjacent heights within a batch", async () => {
    const { writer, tx, balanceChangeRows } = setup();

    await writer.write(tx, [change({ accountId: 1, delta: 5n, height: 10, eventIndex: 0 }), change({ accountId: 1, delta: -2n, height: 13, eventIndex: 0 })]);

    expect(balanceChangeRows().map(row => row.balanceAfter)).toEqual(["5", "3"]);
  });

  it("sorts intents by height then event index before accumulating", async () => {
    const { writer, tx, balanceChangeRows } = setup();

    await writer.write(tx, [change({ accountId: 1, delta: -2n, height: 13, eventIndex: 0 }), change({ accountId: 1, delta: 5n, height: 10, eventIndex: 0 })]);

    expect(balanceChangeRows().map(row => ({ height: row.height, balanceAfter: row.balanceAfter }))).toEqual([
      { height: 10, balanceAfter: "5" },
      { height: 13, balanceAfter: "3" }
    ]);
  });

  it("advances the current-balance snapshot additively with the summed net delta of the inserted rows", async () => {
    const { writer, tx, balanceUpserts, conflictSet } = setup();

    await writer.write(tx, [change({ accountId: 1, delta: 50n, eventIndex: 0 }), change({ accountId: 1, delta: -30n, eventIndex: 1 })]);

    expect(balanceUpserts()).toEqual([{ accountId: 1, denom: "uakt", amount: "20" }]);
    expect(new PgDialect().sqlToQuery(conflictSet()!).sql).toBe(
      'ON CONFLICT (account_id, denom) DO UPDATE SET amount = "cosmos"."account_balances"."amount" + EXCLUDED.amount'
    );
  });

  it("applies zero deltas when a re-commit inserts no new rows", async () => {
    const { writer, tx, balanceUpserts } = setup({ insertReturning: [] });

    await writer.write(tx, [change({ accountId: 1, delta: 50n, eventIndex: 0 })]);

    expect(balanceUpserts()).toEqual([]);
  });

  it("keeps running balances correct while advancing the snapshot only by newly-inserted rows when a batch straddles the sync frontier", async () => {
    const { writer, tx, balanceChangeRows, balanceUpserts } = setup({
      baseline: [{ accountId: 1, denom: "uakt", balanceAfter: "100" }],
      insertReturning: [{ accountId: 1, denom: "uakt", delta: "7" }]
    });

    await writer.write(tx, [change({ accountId: 1, delta: 5n, height: 10, eventIndex: 0 }), change({ accountId: 1, delta: 7n, height: 11, eventIndex: 0 })]);

    expect(balanceChangeRows().map(row => row.balanceAfter)).toEqual(["105", "112"]);
    expect(balanceUpserts()).toEqual([{ accountId: 1, denom: "uakt", amount: "7" }]);
  });

  it("does nothing for an empty intent set", async () => {
    const { writer, tx, calls } = setup();

    await writer.write(tx, []);

    expect(calls()).toBe(0);
  });

  it("reads the baseline once per batch for the distinct account and denom pairs it touches", async () => {
    const { writer, tx, baselineQueries } = setup();

    await writer.write(tx, [
      change({ accountId: 1, denom: "uakt", eventIndex: 0 }),
      change({ accountId: 1, denom: "uakt", eventIndex: 1 }),
      change({ accountId: 2, denom: "uact", height: 12, eventIndex: 0 })
    ]);

    expect(baselineQueries().map(query => query.params)).toEqual([[["1", "2"], ["uakt", "uact"], 10]]);
  });

  it("picks each pair's last ledger entry below the batch by height then event index", async () => {
    const { writer, tx, baselineQueries } = setup();

    await writer.write(tx, [change({ accountId: 1, eventIndex: 0 })]);

    expect(baselineQueries()[0].sql.replace(/\s+/g, " ").trim()).toBe(
      [
        'SELECT touched.account_id AS "accountId", touched.denom, latest.balance_after AS "balanceAfter"',
        "FROM (SELECT pair.account_id::integer, pair.denom FROM unnest($1::text[], $2::text[]) AS pair(account_id, denom)) touched",
        'CROSS JOIN LATERAL ( SELECT entry.balance_after FROM "cosmos"."balance_changes" entry',
        "WHERE entry.account_id = touched.account_id AND entry.denom = touched.denom AND entry.height < $3",
        "ORDER BY entry.height DESC, entry.event_index DESC LIMIT 1 ) latest"
      ].join(" ")
    );
  });

  it("seeds each pair from its own baseline row", async () => {
    const { writer, tx, balanceChangeRows } = setup({
      baseline: [
        { accountId: 1, denom: "uakt", balanceAfter: "100" },
        { accountId: 1, denom: "uact", balanceAfter: "7" },
        { accountId: 2, denom: "uakt", balanceAfter: "30" }
      ]
    });

    await writer.write(tx, [
      change({ accountId: 2, denom: "uakt", delta: 1n, eventIndex: 0 }),
      change({ accountId: 1, denom: "uact", delta: 1n, eventIndex: 1 }),
      change({ accountId: 1, denom: "uakt", delta: 1n, eventIndex: 2 })
    ]);

    expect(balanceChangeRows().map(row => row.balanceAfter)).toEqual(["31", "8", "101"]);
  });

  function change(input: Partial<ResolvedBalanceChange>): ResolvedBalanceChange {
    return {
      accountId: 1,
      counterpartyAccountId: null,
      denom: "uakt",
      delta: 0n,
      reason: "transfer",
      height: 10,
      txIndex: 0,
      eventIndex: 0,
      ...input
    };
  }

  function setup(input?: {
    baseline?: Array<{ accountId: number; denom: string; balanceAfter: string }>;
    insertReturning?: Array<{ accountId: number; denom: string; delta: string }>;
  }) {
    const balanceChangeInserts: Record<string, unknown>[] = [];
    const balanceBalanceUpserts: Record<string, unknown>[] = [];
    let conflictSet: SQL | undefined;
    let calls = 0;
    const baselineQueries: Array<{ sql: string; params: unknown[] }> = [];

    const tx = mock<ChainTransaction>();
    tx.execute.mockImplementation((async (query: SQL) => {
      calls++;
      baselineQueries.push(new PgDialect().sqlToQuery(query));
      return input?.baseline ?? [];
    }) as unknown as ChainTransaction["execute"]);

    const bulkInserter = mock<BulkInserter>();
    bulkInserter.insert.mockImplementation(async (_tx, table, rows, options) => {
      calls++;
      const inserted = rows as Record<string, unknown>[];
      if (table === BalanceChanges) {
        balanceChangeInserts.push(...inserted);
        return input?.insertReturning ?? inserted.map(row => ({ accountId: row.accountId, denom: row.denom, delta: row.delta }));
      }
      balanceBalanceUpserts.push(...inserted);
      conflictSet = options?.onConflict as SQL;
      return [];
    });

    const writer = new BalanceWriter(bulkInserter);
    return {
      writer,
      tx,
      balanceChangeRows: () => balanceChangeInserts,
      balanceUpserts: () => balanceBalanceUpserts,
      conflictSet: () => conflictSet,
      calls: () => calls,
      baselineQueries: () => baselineQueries
    };
  }
});
