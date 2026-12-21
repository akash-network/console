import { eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, BalanceChanges, Blocks, Transactions } from "@src/db/schema";
import type { AddressBalanceChange, ListAddressBalanceHistoryQuery, ListAddressBalanceHistoryResponse } from "@src/http-schemas/address-balance-ledger.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { firstHeightAtOrAfter } from "@src/services/block-time/first-height-at-or-after";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

interface BalanceChangeRow extends Record<string, unknown> {
  height: string | number;
  event_index: number;
  datetime: Date | string | null;
  hash: Buffer | null;
  denom: string;
  amount: string;
  balance_after: string;
  reason: AddressBalanceChange["reason"];
  counterparty: string | null;
}

/**
 * An address's balance ledger: `balance_changes_account_height_idx` orders the address's changes by `(height, event_index)`, so a page is one
 * backward range scan started below the `before` cursor. Block times, hashes and counterparties are looked up for the page's rows alone.
 */
@singleton()
export class AddressBalanceLedgerService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async listHistory(address: string, { denom, from, to, limit, before }: ListAddressBalanceHistoryQuery): Promise<ListAddressBalanceHistoryResponse["data"]> {
    const accountId = await this.#findAccountId(address);
    if (accountId === undefined) {
      return { changes: [], nextCursor: null };
    }

    const onlyDenom = denom === undefined ? sql`` : sql`AND ${BalanceChanges.denom} = ${denom}`;
    const onlyFrom = from === undefined ? sql`` : sql`AND ${BalanceChanges.height} >= ${firstHeightAtOrAfter(new Date(from))}`;
    const onlyTo = to === undefined ? sql`` : sql`AND ${BalanceChanges.height} < ${firstHeightAtOrAfter(new Date(to))}`;
    const onlyBeforeCursor =
      before === undefined ? sql`` : sql`AND (${BalanceChanges.height}, ${BalanceChanges.eventIndex}) < (${sql.join(toCursorKey(before), sql`, `)})`;

    const rows = await this.#db.execute<BalanceChangeRow>(sql`
      WITH page AS (
        SELECT ${BalanceChanges.height} AS height, ${BalanceChanges.eventIndex} AS event_index, ${BalanceChanges.txIndex} AS tx_index,
               ${BalanceChanges.denom} AS denom, ${BalanceChanges.delta} AS delta, ${BalanceChanges.balanceAfter} AS balance_after,
               ${BalanceChanges.reason} AS reason, ${BalanceChanges.counterpartyAccountId} AS counterparty_account_id
        FROM ${BalanceChanges}
        WHERE ${BalanceChanges.accountId} = ${accountId} ${onlyDenom} ${onlyFrom} ${onlyTo} ${onlyBeforeCursor}
        ORDER BY ${BalanceChanges.height} DESC, ${BalanceChanges.eventIndex} DESC
        LIMIT ${limit + 1}
      )
      SELECT page.height, page.event_index, ${Blocks.datetime} AS datetime, ${Transactions.hash} AS hash, page.denom, page.delta::text AS amount,
             page.balance_after::text AS balance_after, page.reason, ${Accounts.address} AS counterparty
      FROM page
      LEFT JOIN ${Blocks} ON ${Blocks.height} = page.height
      LEFT JOIN ${Transactions} ON ${Transactions.height} = page.height AND ${Transactions.index} = page.tx_index
      LEFT JOIN ${Accounts} ON ${Accounts.id} = page.counterparty_account_id
      ORDER BY page.height DESC, page.event_index DESC
    `);
    const page = rows.slice(0, limit);

    return { changes: page.map(toBalanceChange), nextCursor: rows.length > limit ? toCursor(page[page.length - 1]) : null };
  }

  /** The ledger is read by account id on its own, never joined to the address, so the planner orders the address's changes off the index instead of sorting them. */
  async #findAccountId(address: string): Promise<number | undefined> {
    const [account] = await this.#db.select({ id: Accounts.id }).from(Accounts).where(eq(Accounts.address, address));
    return account?.id;
  }
}

function toCursor(row: BalanceChangeRow): string {
  return `${row.height}-${row.event_index}`;
}

function toCursorKey(cursor: string) {
  const [height, eventIndex] = cursor.split("-");
  return [sql`${height}::bigint`, sql`${eventIndex}::integer`];
}

function toBalanceChange(row: BalanceChangeRow): AddressBalanceChange {
  return {
    height: Number(row.height),
    datetime: row.datetime === null ? null : new Date(row.datetime).toISOString(),
    txHash: row.hash ? toHex(row.hash) : null,
    denom: row.denom,
    amount: row.amount,
    balanceAfter: row.balance_after,
    reason: row.reason,
    counterparty: row.counterparty
  };
}
