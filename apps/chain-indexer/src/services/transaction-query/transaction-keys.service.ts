import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { inject, singleton } from "tsyringe";

import { Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { ListTransactionsQuery } from "@src/http-schemas/transactions.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { firstHeightAtOrAfter } from "@src/services/block-time/first-height-at-or-after";

/** A page filtered by type and result looks through at most this many transactions of the type, so one that hardly ever fails is not read to its beginning. */
export const TRANSACTION_SCAN_BUDGET = 5_000;
/** Each type is walked as far as the page looks, so a filter naming many types looks less far to keep one request's reading bounded. */
const MAX_SCANNED_MESSAGES = 10 * TRANSACTION_SCAN_BUDGET;

export interface TransactionKey {
  height: number;
  index: number;
}

export interface TransactionKeyPage {
  keys: TransactionKey[];
  nextCursor: string | null;
}

interface KeyRow extends Record<string, unknown> {
  height: string;
  index: number;
}

interface ScannedRow extends KeyRow {
  is_match: boolean;
  is_last_scanned: boolean;
}

/** The heights a listing covers, both inclusive, and the transaction it continues after. */
interface Span {
  lowest: number;
  highest: number;
  after: TransactionKey | undefined;
}

type ResultFilter = ListTransactionsQuery["result"];

/**
 * Finds which transactions make up a page, newest block first and in block order within one. Without a type the transactions' own key is walked
 * backwards, or the index of failed ones; with a type each version of it is walked in the messages' type index and the walks are merged.
 */
@singleton()
export class TransactionKeysService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async find(query: ListTransactionsQuery, scanBudget = TRANSACTION_SCAN_BUDGET, maxScannedMessages = MAX_SCANNED_MESSAGES): Promise<TransactionKeyPage> {
    const span = await this.#resolveSpan(query);

    if (query.type === undefined) return await this.#findAmongAll(span, query);

    const typeIds = await this.#findTypeIds(query.type.split(","));
    if (typeIds.length === 0) return { keys: [], nextCursor: null };

    return query.result === undefined
      ? await this.#findOfTypes(typeIds, span, query.limit)
      : await this.#findOfTypesWithResult(typeIds, span, query.result, query.limit, Math.min(scanBudget, Math.ceil(maxScannedMessages / typeIds.length)));
  }

  /** Read before the listing itself, which can then give its heights as values the planner sizes the range by. */
  async #resolveSpan({ from, to, before }: ListTransactionsQuery): Promise<Span> {
    const after = before === undefined ? undefined : parseCursor(before);
    const [lowest, end] = await Promise.all([
      from === undefined ? 0 : this.#findHeight(from),
      to === undefined ? Number.MAX_SAFE_INTEGER : this.#findHeight(to)
    ]);

    return { lowest, highest: Math.min(end - 1, after?.height ?? end), after };
  }

  async #findHeight(time: string): Promise<number> {
    const [row] = await this.#db.execute<{ height: string }>(sql`SELECT ${firstHeightAtOrAfter(new Date(time))} AS height`);
    return Math.min(Number(row.height), Number.MAX_SAFE_INTEGER);
  }

  async #findTypeIds(wanted: string[]): Promise<number[]> {
    const types = await this.#db.select().from(MessageTypes);
    return types.filter(({ type }) => wanted.some(name => type === name || type.endsWith(`.${name}`))).map(({ id }) => id);
  }

  async #findAmongAll(span: Span, { result, limit }: ListTransactionsQuery): Promise<TransactionKeyPage> {
    const rows = await this.#db.execute<KeyRow>(sql`
      SELECT ${Transactions.height} AS height, ${Transactions.index} AS index
      FROM ${Transactions}
      WHERE ${withinSpan(span, Transactions.height, Transactions.index)} ${result === undefined ? sql`` : sql`AND ${hasResult(result)}`}
      ORDER BY ${Transactions.height} DESC, ${Transactions.index}
      LIMIT ${limit + 1}
    `);
    return toFullPage(rows, limit);
  }

  async #findOfTypes(typeIds: number[], span: Span, limit: number): Promise<TransactionKeyPage> {
    return toFullPage(await this.#db.execute<KeyRow>(scanTypes(typeIds, span, limit + 1)), limit);
  }

  /** Failures are looked up in the index of failed transactions alone, since reading thousands of scattered transactions for their code takes seconds. */
  async #findOfTypesWithResult(
    typeIds: number[],
    span: Span,
    result: NonNullable<ResultFilter>,
    limit: number,
    scanBudget: number
  ): Promise<TransactionKeyPage> {
    const rows = await this.#db.execute<ScannedRow>(sql`
      WITH scanned AS (${scanTypes(typeIds, span, scanBudget)}),
      checked AS (
        SELECT scanned.height, scanned.index, ${Transactions.height} IS ${result === "failed" ? sql`NOT NULL` : sql`NULL`} AS is_match,
               row_number() OVER (ORDER BY scanned.height DESC, scanned.index) AS position
        FROM scanned
        LEFT JOIN ${Transactions} ON ${Transactions.height} = scanned.height AND ${Transactions.index} = scanned.index AND ${Transactions.code} <> 0
      )
      SELECT height, index, is_match, position = ${scanBudget} AS is_last_scanned FROM checked
      WHERE is_match OR position = ${scanBudget}
      ORDER BY position
      LIMIT ${limit + 1}
    `);
    const matches = rows.filter(row => row.is_match);

    if (matches.length > limit) return toFullPage(matches, limit);

    const lastScanned = rows.find(row => row.is_last_scanned);
    return { keys: matches.map(toKey), nextCursor: lastScanned ? toCursor(toKey(lastScanned)) : null };
  }
}

/** Every type is walked as far as the page could need of it alone, since how the types interleave is only known once they are merged. */
function scanTypes(typeIds: number[], span: Span, limit: number): SQL {
  return sql`
    SELECT DISTINCT hit.height, hit.index
    FROM unnest(${sql.param(typeIds)}::integer[]) AS wanted(type_id)
    CROSS JOIN LATERAL (
      SELECT DISTINCT ${Messages.height} AS height, ${Messages.txIndex} AS index
      FROM ${Messages}
      WHERE ${Messages.typeId} = wanted.type_id AND ${withinSpan(span, Messages.height, Messages.txIndex)}
      ORDER BY ${Messages.height} DESC, ${Messages.txIndex}
      LIMIT ${limit}
    ) hit
    ORDER BY hit.height DESC, hit.index
    LIMIT ${limit}
  `;
}

function withinSpan({ lowest, highest, after }: Span, height: PgColumn, index: PgColumn): SQL {
  const inHeights = sql`${height} >= ${lowest} AND ${height} <= ${highest}`;
  return after ? sql`${inHeights} AND (${height} < ${after.height} OR ${index} > ${after.index})` : inHeights;
}

function hasResult(result: NonNullable<ResultFilter>): SQL {
  return result === "failed" ? sql`${Transactions.code} <> 0` : sql`${Transactions.code} = 0`;
}

function toFullPage(rows: KeyRow[], limit: number): TransactionKeyPage {
  const keys = rows.slice(0, limit).map(toKey);
  return { keys, nextCursor: rows.length > limit ? toCursor(keys[limit - 1]) : null };
}

function toKey({ height, index }: KeyRow): TransactionKey {
  return { height: Number(height), index };
}

function parseCursor(cursor: string): TransactionKey {
  const [height, index] = cursor.split("-").map(Number);
  return { height, index };
}

function toCursor({ height, index }: TransactionKey): string {
  return `${height}-${index}`;
}
