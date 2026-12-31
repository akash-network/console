import { and, desc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, AccountTxs, Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { AddressMessage, ListAddressMessagesResponse } from "@src/http-schemas/address-messages.schema";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { Registry } from "@src/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import { toProtoJson } from "@src/services/transaction-mapping/message-proto-json";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

/** A page reads at most this many of the address's transactions, so a type the address rarely sent never walks its whole history in one statement. */
export const ADDRESS_MESSAGES_SCAN_BUDGET = 5_000;

export interface AddressMessagesPage {
  type?: string;
  limit: number;
  before?: string;
}

interface MessageKey {
  height: number;
  txIndex: number;
  index: number;
}

const EMPTY_PAGE: ListAddressMessagesResponse["data"] = { messages: [], nextCursor: null };

/**
 * The messages of the transactions an address signed or moved coins in, newest first. The activity log's key `(account_id, height, tx_index)`
 * orders a bounded slice of the history, messages join it by their own primary key, and bodies are read only for the page.
 */
@singleton()
export class AddressMessagesService {
  readonly #db: ChainDatabase;
  readonly #registry: Registry;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(TYPE_REGISTRY) registry: Registry) {
    this.#db = db;
    this.#registry = registry;
  }

  async list(address: string, { type, limit, before }: AddressMessagesPage): Promise<ListAddressMessagesResponse["data"]> {
    const [account] = await this.#db.select({ id: Accounts.id }).from(Accounts).where(eq(Accounts.address, address));
    if (!account) {
      return EMPTY_PAGE;
    }
    const typeId = type === undefined ? undefined : await this.#findTypeId(type);
    if (typeId === null) {
      return EMPTY_PAGE;
    }

    const cursor = before === undefined ? undefined : parseCursor(before);
    const { page, nextCursor } = await this.#db.transaction(tx => this.#scanPage(tx, account.id, typeId, cursor, limit), {
      isolationLevel: "repeatable read",
      accessMode: "read only"
    });
    return { messages: await this.#readMessages(page), nextCursor };
  }

  /** Both statements share one snapshot, so a row committed between them cannot move the scan boundary the cursor resumes from. */
  async #scanPage(
    tx: ChainTransaction,
    accountId: number,
    typeId: number | undefined,
    cursor: MessageKey | undefined,
    limit: number
  ): Promise<{ page: MessageKey[]; nextCursor: string | null }> {
    const scanned = scanHistory(tx, accountId, cursor);
    const keys = await tx
      .with(scanned)
      .select({ height: Messages.height, txIndex: Messages.txIndex, index: Messages.index })
      .from(scanned)
      .innerJoin(Messages, and(eq(Messages.height, scanned.height), eq(Messages.txIndex, scanned.txIndex)))
      .where(
        and(
          typeId === undefined ? undefined : eq(Messages.typeId, typeId),
          cursor === undefined ? undefined : sql`(${Messages.height}, ${Messages.txIndex}, ${Messages.index}) < (${cursor.height}, ${cursor.txIndex}, ${cursor.index})`
        )
      )
      .orderBy(desc(Messages.height), desc(Messages.txIndex), desc(Messages.index))
      .limit(limit + 1);

    const page = keys.slice(0, limit);
    const nextCursor = keys.length > limit ? toCursor(page[page.length - 1]) : await findScanBoundary(tx, accountId, cursor);
    return { page, nextCursor };
  }

  async #findTypeId(type: string): Promise<number | null> {
    const [messageType] = await this.#db.select({ id: MessageTypes.id }).from(MessageTypes).where(eq(MessageTypes.type, type));
    return messageType?.id ?? null;
  }

  async #readMessages(keys: MessageKey[]): Promise<AddressMessage[]> {
    if (keys.length === 0) {
      return [];
    }

    const triples = sql.join(
      keys.map(key => sql`(${key.height}, ${key.txIndex}, ${key.index})`),
      sql`, `
    );
    const rows = await this.#db
      .select({
        height: Messages.height,
        txIndex: Messages.txIndex,
        index: Messages.index,
        type: MessageTypes.type,
        body: Messages.body,
        datetime: Blocks.datetime,
        txHash: Transactions.hash,
        code: Transactions.code
      })
      .from(Messages)
      .innerJoin(MessageTypes, eq(Messages.typeId, MessageTypes.id))
      .innerJoin(Transactions, and(eq(Transactions.height, Messages.height), eq(Transactions.index, Messages.txIndex)))
      .innerJoin(Blocks, eq(Blocks.height, Messages.height))
      .where(sql`(${Messages.height}, ${Messages.txIndex}, ${Messages.index}) IN (${triples})`)
      .orderBy(desc(Messages.height), desc(Messages.txIndex), desc(Messages.index));

    return rows.map(row => ({
      height: row.height,
      datetime: row.datetime.toISOString(),
      txIndex: row.txIndex,
      txHash: toHex(row.txHash),
      code: row.code,
      index: row.index,
      type: row.type,
      data: toProtoJson(this.#registry, row.type, row.body)
    }));
  }
}

function scanHistory(tx: ChainTransaction, accountId: number, cursor: MessageKey | undefined) {
  return tx.$with("scanned").as(
    tx
      .select({ height: AccountTxs.height, txIndex: AccountTxs.txIndex })
      .from(AccountTxs)
      .where(
        and(
          eq(AccountTxs.accountId, accountId),
          cursor === undefined ? undefined : sql`(${AccountTxs.height}, ${AccountTxs.txIndex}) <= (${cursor.height}, ${cursor.txIndex})`
        )
      )
      .orderBy(desc(AccountTxs.height), desc(AccountTxs.txIndex))
      .limit(ADDRESS_MESSAGES_SCAN_BUDGET)
  );
}

/** A page that came up short either reached the end of the history or used up its scan budget; the latter resumes below the last transaction it read. */
async function findScanBoundary(tx: ChainTransaction, accountId: number, cursor: MessageKey | undefined): Promise<string | null> {
  const scanned = scanHistory(tx, accountId, cursor);
  const [boundary] = await tx
    .with(scanned)
    .select({ height: scanned.height, txIndex: scanned.txIndex })
    .from(scanned)
    .orderBy(desc(scanned.height), desc(scanned.txIndex))
    .offset(ADDRESS_MESSAGES_SCAN_BUDGET - 1)
    .limit(1);
  return boundary ? toCursor({ height: boundary.height, txIndex: boundary.txIndex, index: 0 }) : null;
}

function parseCursor(cursor: string): MessageKey {
  const [height, txIndex, index] = cursor.split("-").map(Number);
  return { height, txIndex, index };
}

function toCursor(key: MessageKey): string {
  return `${key.height}-${key.txIndex}-${key.index}`;
}
