import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { BulkInserter } from "@src/db/bulk-inserter.service";
import { AccountBalances, BalanceChanges } from "@src/db/schema";
import type { BalanceReason } from "@src/pipeline/balance/reason-classifier";
import type { ChainTransaction } from "@src/providers/db.provider";

/** A derived balance change whose addresses have been interned to account ids, ready to persist. */
export interface ResolvedBalanceChange {
  accountId: number;
  counterpartyAccountId: number | null;
  denom: string;
  delta: bigint;
  reason: BalanceReason;
  height: number;
  txIndex: number | null;
  eventIndex: number;
}

type InsertedChange = {
  accountId: number;
  denom: string;
  delta: string;
};

const keyOf = (accountId: number, denom: string) => `${accountId}:${denom}`;

/**
 * Appends balance changes to the ledger and folds them into the current-balance snapshot, idempotently.
 * Runs inside the committer's transaction. The `(height, event_index)` unique index is the serialization
 * point: `onConflictDoNothing().returning()` yields only rows this call actually inserted, so re-committing
 * a block (rolling deploy, backfill overlapping the frontier) inserts zero rows and applies zero deltas.
 * The current-balance snapshot is only ever advanced by the returned rows, so it stays a pure projection of
 * the ledger and remains rebuildable from it.
 */
@singleton()
export class BalanceWriter {
  readonly #bulkInserter: BulkInserter;

  constructor(@inject(BulkInserter) bulkInserter: BulkInserter) {
    this.#bulkInserter = bulkInserter;
  }

  async write(tx: ChainTransaction, intents: ResolvedBalanceChange[]): Promise<void> {
    if (intents.length === 0) {
      return;
    }

    const ordered = [...intents].sort((a, b) => a.height - b.height || a.eventIndex - b.eventIndex);
    const firstHeight = ordered[0].height;

    const baseline = await this.#readLedgerBaseline(tx, ordered, firstHeight);
    const changeRows = this.#accumulateRunningBalances(ordered, baseline);

    const inserted = await this.#insertChanges(tx, changeRows);
    if (inserted.length === 0) {
      return;
    }

    await this.#applyNetDeltas(tx, inserted);
  }

  /** Seeds from the ledger rather than `account_balances`, which a concurrent frontier writer may already have advanced; each pair gets its own backward index scan because sorting a busy account's whole history costs seconds per block. */
  async #readLedgerBaseline(tx: ChainTransaction, intents: ResolvedBalanceChange[], firstHeight: number): Promise<Map<string, bigint>> {
    const touched = [...new Map(intents.map(intent => [keyOf(intent.accountId, intent.denom), intent])).values()];
    const accountIds = sql.param(touched.map(intent => String(intent.accountId)));
    const denoms = sql.param(touched.map(intent => intent.denom));

    const rows = await tx.execute<{ accountId: number; denom: string; balanceAfter: string }>(sql`
      SELECT touched.account_id AS "accountId", touched.denom, latest.balance_after AS "balanceAfter"
      FROM (SELECT pair.account_id::integer, pair.denom FROM unnest(${accountIds}::text[], ${denoms}::text[]) AS pair(account_id, denom)) touched
      CROSS JOIN LATERAL (
        SELECT entry.balance_after
        FROM ${BalanceChanges} entry
        WHERE entry.account_id = touched.account_id AND entry.denom = touched.denom AND entry.height < ${firstHeight}
        ORDER BY entry.height DESC, entry.event_index DESC
        LIMIT 1
      ) latest
    `);

    return new Map([...rows].map(row => [keyOf(row.accountId, row.denom), BigInt(row.balanceAfter)]));
  }

  #accumulateRunningBalances(intents: ResolvedBalanceChange[], baseline: Map<string, bigint>): (typeof BalanceChanges.$inferInsert)[] {
    const running = new Map<string, bigint>();

    return intents.map(intent => {
      const key = keyOf(intent.accountId, intent.denom);
      const previous = running.get(key) ?? baseline.get(key) ?? 0n;
      const balanceAfter = previous + intent.delta;
      running.set(key, balanceAfter);

      return {
        accountId: intent.accountId,
        denom: intent.denom,
        delta: intent.delta.toString(),
        balanceAfter: balanceAfter.toString(),
        reason: intent.reason,
        height: intent.height,
        txIndex: intent.txIndex,
        eventIndex: intent.eventIndex,
        counterpartyAccountId: intent.counterpartyAccountId
      };
    });
  }

  async #insertChanges(tx: ChainTransaction, changeRows: (typeof BalanceChanges.$inferInsert)[]): Promise<InsertedChange[]> {
    return await this.#bulkInserter.insert<typeof BalanceChanges, InsertedChange>(tx, BalanceChanges, changeRows, {
      returning: sql`account_id AS "accountId", denom, delta`
    });
  }

  /** Advances the current balance only by the rows actually inserted, summed per account+denom, so overlapping writers apply each delta exactly once. */
  async #applyNetDeltas(tx: ChainTransaction, inserted: InsertedChange[]): Promise<void> {
    const netByKey = new Map<string, { accountId: number; denom: string; amount: bigint }>();
    for (const row of inserted) {
      const key = keyOf(row.accountId, row.denom);
      const existing = netByKey.get(key);
      if (existing) {
        existing.amount += BigInt(row.delta);
      } else {
        netByKey.set(key, { accountId: row.accountId, denom: row.denom, amount: BigInt(row.delta) });
      }
    }

    const balanceRows = [...netByKey.values()]
      .sort((a, b) => a.accountId - b.accountId || a.denom.localeCompare(b.denom))
      .map(entry => ({ accountId: entry.accountId, denom: entry.denom, amount: entry.amount.toString() }));

    await this.#bulkInserter.insert(tx, AccountBalances, balanceRows, {
      onConflict: sql`ON CONFLICT (account_id, denom) DO UPDATE SET amount = ${AccountBalances.amount} + EXCLUDED.amount`
    });
  }
}
