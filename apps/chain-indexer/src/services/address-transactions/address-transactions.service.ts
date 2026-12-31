import type { SQL } from "drizzle-orm";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { inject, singleton } from "tsyringe";

import { Accounts, AccountTxs, Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { AddressTransaction, ListAddressTransactionsResponse } from "@src/http-schemas/address-transactions.schema";
import type { AccountTxRole } from "@src/pipeline/balance/account-tx-roles";
import { decodeRoles } from "@src/pipeline/balance/account-tx-roles";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { MESSAGE_LIST_COLUMNS } from "@src/services/transaction-mapping/message-list-columns";
import type { MessageRow } from "@src/services/transaction-mapping/transaction-mapping";
import { groupMessagesByTransaction, toBlockTransaction } from "@src/services/transaction-mapping/transaction-mapping";

export interface AddressTransactionsPage {
  skip: number;
  limit: number;
  before?: string;
}

interface TransactionKey {
  height: number;
  txIndex: number;
}

/**
 * Address history off the activity log: `account_txs` is keyed `(account_id, height, tx_index)`, so one
 * backward scan of that key, started below the `before` cursor, orders a page newest-first, reading one row past it to tell whether more follow
 * instead of counting the address's whole history. Transactions and messages are then fetched by their own primary keys for just the page.
 */
@singleton()
export class AddressTransactionsService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  /** The block of the first transaction the address signed or moved coins in; null for an address that has none. */
  async findFirstHeight(address: string): Promise<number | null> {
    const accountId = await this.#findAccountId(address);
    if (accountId === undefined) {
      return null;
    }

    const [first] = await this.#db
      .select({ height: AccountTxs.height })
      .from(AccountTxs)
      .where(eq(AccountTxs.accountId, accountId))
      .orderBy(asc(AccountTxs.height))
      .limit(1);

    return first?.height ?? null;
  }

  async list(address: string, page: AddressTransactionsPage): Promise<ListAddressTransactionsResponse["data"]> {
    const accountId = await this.#findAccountId(address);
    if (accountId === undefined) {
      return { hasMore: false, nextCursor: null, transactions: [] };
    }

    const cursor = page.before === undefined ? undefined : parseCursor(page.before);
    const rows = await this.#db
      .select({ height: AccountTxs.height, txIndex: AccountTxs.txIndex, roles: AccountTxs.roles })
      .from(AccountTxs)
      .where(
        and(
          eq(AccountTxs.accountId, accountId),
          cursor === undefined ? undefined : sql`(${AccountTxs.height}, ${AccountTxs.txIndex}) < (${cursor.height}, ${cursor.txIndex})`
        )
      )
      .orderBy(desc(AccountTxs.height), desc(AccountTxs.txIndex))
      .limit(page.limit + 1)
      .offset(page.skip);
    const hasMore = rows.length > page.limit;
    const hits = rows.slice(0, page.limit);
    const nextCursor = hasMore ? toCursor(hits[hits.length - 1]) : null;

    if (hits.length === 0) {
      return { hasMore, nextCursor, transactions: [] };
    }

    const pairs = sql.join(
      hits.map(hit => sql`(${hit.height}, ${hit.txIndex})`),
      sql`, `
    );
    const [transactions, messages] = await Promise.all([
      this.#db
        .select({ transaction: Transactions, datetime: Blocks.datetime })
        .from(Transactions)
        .innerJoin(Blocks, eq(Blocks.height, Transactions.height))
        .where(inPairs(Transactions.height, Transactions.index, pairs)),
      this.#db
        .select(MESSAGE_LIST_COLUMNS)
        .from(Messages)
        .innerJoin(MessageTypes, eq(Messages.typeId, MessageTypes.id))
        .where(inPairs(Messages.height, Messages.txIndex, pairs))
        .orderBy(asc(Messages.index))
    ]);

    const transactionByKey = new Map(transactions.map(row => [pairKey(row.transaction.height, row.transaction.index), row]));
    const messagesByHeight = new Map<number, ReturnType<typeof groupMessagesByTransaction>>();
    for (const height of new Set(messages.map(message => message.height))) {
      messagesByHeight.set(height, groupMessagesByTransaction(messages.filter(message => message.height === height)));
    }

    return {
      hasMore,
      nextCursor,
      transactions: hits.map(hit => {
        const row = transactionByKey.get(pairKey(hit.height, hit.txIndex));
        if (!row) {
          throw new Error(`Activity log references transaction ${hit.height}:${hit.txIndex} that is not stored`);
        }
        return toAddressTransaction(row.transaction, row.datetime, decodeRoles(hit.roles), messagesByHeight.get(hit.height)?.get(hit.txIndex) ?? []);
      })
    };
  }

  /** The activity log is read by account id on its own, never joined to the address: with the join the planner reads an address's whole history and sorts it. */
  async #findAccountId(address: string): Promise<number | undefined> {
    const [account] = await this.#db.select({ id: Accounts.id }).from(Accounts).where(eq(Accounts.address, address));
    return account?.id;
  }
}

function parseCursor(cursor: string): TransactionKey {
  const [height, txIndex] = cursor.split("-").map(Number);
  return { height, txIndex };
}

function toCursor(key: TransactionKey): string {
  return `${key.height}-${key.txIndex}`;
}

function inPairs(heightColumn: PgColumn, indexColumn: PgColumn, pairs: SQL): SQL {
  return sql`(${heightColumn}, ${indexColumn}) IN (${pairs})`;
}

function pairKey(height: number, txIndex: number): string {
  return `${height}:${txIndex}`;
}

function toAddressTransaction(
  transaction: typeof Transactions.$inferSelect,
  datetime: Date,
  roles: AccountTxRole[],
  messages: MessageRow[]
): AddressTransaction {
  const { index: _index, ...blockTransaction } = toBlockTransaction(transaction, messages);
  return { height: transaction.height, datetime: datetime.toISOString(), roles, ...blockTransaction };
}
