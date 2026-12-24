import { eq, sql } from "drizzle-orm";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { Accounts, BalanceChanges, Blocks, Transactions } from "@src/db/schema";
import type {
  AddressBalanceChange,
  BalanceSummaryTotal,
  GetAddressBalanceSummaryResponse,
  ListAddressBalanceHistoryQuery,
  ListAddressBalanceHistoryResponse
} from "@src/http-schemas/address-balance-ledger.schema";
import { DEFAULT_BALANCE_SUMMARY_DAYS, MAX_BALANCE_SUMMARY_DAYS } from "@src/http-schemas/address-balance-ledger.schema";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { firstHeightAtOrAfter } from "@src/services/block-time/first-height-at-or-after";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

export interface BalanceSummaryWindow {
  from: Date;
  to: Date;
}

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

/** How far back a filter looks for its matches in one request: the busiest accounts change millions of times. */
const MAX_SCANNED_CHANGES = 20_000;

interface BalanceSummaryRow extends Record<string, unknown> {
  reason: BalanceSummaryTotal["reason"];
  denom: string;
  received: string;
  sent: string;
  net: string;
  count: string | number;
}

/**
 * An address's balance ledger: `balance_changes_account_height_idx` orders the address's changes by `(height, event_index)`, so a page is one
 * backward range scan started below the `before` cursor, and a window's totals one range of the same index. Block times, hashes and
 * counterparties are looked up for the page's rows alone.
 */
@singleton()
export class AddressBalanceLedgerService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async listHistory(
    address: string,
    { denom, from, to, reason, direction, limit, before }: ListAddressBalanceHistoryQuery,
    maxScannedChanges = MAX_SCANNED_CHANGES
  ): Promise<ListAddressBalanceHistoryResponse["data"]> {
    const accountId = await this.#findAccountId(address);
    if (accountId === undefined) {
      return { changes: [], nextCursor: null };
    }

    const onlyDenom = denom === undefined ? sql`` : sql`AND ${BalanceChanges.denom} = ${denom}`;
    const onlyFrom = from === undefined ? sql`` : sql`AND ${BalanceChanges.height} >= ${firstHeightAtOrAfter(new Date(from))}`;
    const onlyTo = to === undefined ? sql`` : sql`AND ${BalanceChanges.height} < ${firstHeightAtOrAfter(new Date(to))}`;
    const onlyBeforeCursor =
      before === undefined ? sql`` : sql`AND (${BalanceChanges.height}, ${BalanceChanges.eventIndex}) < (${sql.join(toCursorKey(before), sql`, `)})`;

    const changesBeforeCursor = sql`FROM ${BalanceChanges} WHERE ${BalanceChanges.accountId} = ${accountId} ${onlyDenom} ${onlyFrom} ${onlyTo} ${onlyBeforeCursor}
      ORDER BY ${BalanceChanges.height} DESC, ${BalanceChanges.eventIndex} DESC`;
    const isFiltered = reason !== undefined || direction !== undefined;
    const onlyReason = reason === undefined ? sql`` : sql`AND scanned.reason = ${reason}`;
    const onlyDirection = direction === undefined ? sql`` : direction === "in" ? sql`AND scanned.delta > 0` : sql`AND scanned.delta < 0`;

    const findRows = (tx: ChainTransaction) =>
      tx.execute<BalanceChangeRow>(sql`
      WITH page AS (
        SELECT * FROM (
        SELECT ${BalanceChanges.height} AS height, ${BalanceChanges.eventIndex} AS event_index, ${BalanceChanges.txIndex} AS tx_index,
               ${BalanceChanges.denom} AS denom, ${BalanceChanges.delta} AS delta, ${BalanceChanges.balanceAfter} AS balance_after,
               ${BalanceChanges.reason} AS reason, ${BalanceChanges.counterpartyAccountId} AS counterparty_account_id
        ${changesBeforeCursor}
        LIMIT ${isFiltered ? maxScannedChanges : limit + 1}
        ) scanned
        WHERE true ${onlyReason} ${onlyDirection}
        ORDER BY scanned.height DESC, scanned.event_index DESC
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
    const findLastScanned = (tx: ChainTransaction) =>
      tx.execute<Pick<BalanceChangeRow, "height" | "event_index">>(sql`
        SELECT ${BalanceChanges.height} AS height, ${BalanceChanges.eventIndex} AS event_index ${changesBeforeCursor}
        OFFSET ${maxScannedChanges - 1} LIMIT 1
      `);

    return await this.#db.transaction(
      async tx => {
        const rows = await findRows(tx);
        if (rows.length > limit) {
          const page = rows.slice(0, limit);
          return { changes: page.map(toBalanceChange), nextCursor: toCursor(page[page.length - 1]) };
        }

        const [lastScanned] = isFiltered ? await findLastScanned(tx) : [];
        return { changes: rows.map(toBalanceChange), nextCursor: lastScanned ? toCursor(lastScanned) : null };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  async summarize(address: string, { from, to }: BalanceSummaryWindow): Promise<GetAddressBalanceSummaryResponse["data"]> {
    const window = { from: from.toISOString(), to: to.toISOString() };
    const accountId = await this.#findAccountId(address);
    if (accountId === undefined) {
      return { ...window, totals: [] };
    }

    const rows = await this.#db.execute<BalanceSummaryRow>(sql`
      SELECT ${BalanceChanges.reason} AS reason, ${BalanceChanges.denom} AS denom,
             COALESCE(sum(${BalanceChanges.delta}) FILTER (WHERE ${BalanceChanges.delta} > 0), 0)::text AS received,
             COALESCE(-sum(${BalanceChanges.delta}) FILTER (WHERE ${BalanceChanges.delta} < 0), 0)::text AS sent,
             sum(${BalanceChanges.delta})::text AS net,
             count(*) AS count
      FROM ${BalanceChanges}
      WHERE ${BalanceChanges.accountId} = ${accountId}
        AND ${BalanceChanges.height} >= ${firstHeightAtOrAfter(from)}
        AND ${BalanceChanges.height} < ${firstHeightAtOrAfter(to)}
      GROUP BY ${BalanceChanges.reason}, ${BalanceChanges.denom}
      ORDER BY ${BalanceChanges.reason}, ${BalanceChanges.denom}
    `);

    return { ...window, totals: rows.map(row => ({ ...row, count: Number(row.count) })) };
  }

  /** The ledger is read by account id on its own, never joined to the address, so the planner orders the address's changes off the index instead of sorting them. */
  async #findAccountId(address: string): Promise<number | undefined> {
    const [account] = await this.#db.select({ id: Accounts.id }).from(Accounts).where(eq(Accounts.address, address));
    return account?.id;
  }
}

const MILLISECONDS_PER_DAY = 86_400_000;

/** Fills the summary window's open ends, a default span back from now, and refuses a window wider than a summary may add up. */
export function resolveBalanceSummaryWindow(query: { from?: string; to?: string }, now: Date): BalanceSummaryWindow {
  const to = query.to === undefined ? now : new Date(query.to);
  const from = query.from === undefined ? new Date(to.getTime() - DEFAULT_BALANCE_SUMMARY_DAYS * MILLISECONDS_PER_DAY) : new Date(query.from);

  if (from >= to) {
    throw createError(400, "The window must start before it ends");
  }
  if (to.getTime() - from.getTime() > MAX_BALANCE_SUMMARY_DAYS * MILLISECONDS_PER_DAY) {
    throw createError(400, `The window spans at most ${MAX_BALANCE_SUMMARY_DAYS} days`);
  }

  return { from, to };
}

function toCursor(row: Pick<BalanceChangeRow, "height" | "event_index">): string {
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
