import { and, asc, desc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { BlockEvents, Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import { decodeEventLog } from "@src/events/event-log-codec";
import type { ExplorerEvent } from "@src/events/explorer-events";
import type { TransactionDetail, TransactionSummary } from "@src/http-schemas/transactions.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { Registry } from "@src/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import { deriveMessageAmount } from "@src/services/transaction-mapping/message-amount";
import { MESSAGE_LIST_COLUMNS } from "@src/services/transaction-mapping/message-list-columns";
import { toProtoJson } from "@src/services/transaction-mapping/message-proto-json";
import type { RawMessage } from "@src/services/transaction-mapping/raw-message-proto-json";
import { rawMessageToProtoJson } from "@src/services/transaction-mapping/raw-message-proto-json";
import { findRelatedDeployment } from "@src/services/transaction-mapping/related-deployment";
import type { MessageRow } from "@src/services/transaction-mapping/transaction-mapping";
import { toBlockTransaction } from "@src/services/transaction-mapping/transaction-mapping";
import { RawTransactionMessagesService } from "@src/services/transaction-query/raw-transaction-messages.service";

type TransactionRow = typeof Transactions.$inferSelect;

/**
 * Read side of `cosmos.transactions`: the latest transactions walk the primary key backwards, and a transaction by hash is one
 * hash-index lookup; messages follow by key prefix. The list reads only the two body fields an amount can come from, not whole bodies.
 */
@singleton()
export class TransactionQueryService {
  readonly #db: ChainDatabase;
  readonly #registry: Registry;
  readonly #rawMessages: RawTransactionMessagesService;

  constructor(
    @inject(CHAIN_DB) db: ChainDatabase,
    @inject(TYPE_REGISTRY) registry: Registry,
    @inject(RawTransactionMessagesService) rawMessages: RawTransactionMessagesService
  ) {
    this.#db = db;
    this.#registry = registry;
    this.#rawMessages = rawMessages;
  }

  async listLatest(limit: number): Promise<TransactionSummary[]> {
    const rows = await this.#db
      .select({ transaction: Transactions, datetime: Blocks.datetime })
      .from(Transactions)
      .innerJoin(Blocks, eq(Blocks.height, Transactions.height))
      .orderBy(desc(Transactions.height), asc(Transactions.index))
      .limit(limit);
    if (rows.length === 0) {
      return [];
    }

    const pairs = sql.join(
      rows.map(row => sql`(${row.transaction.height}, ${row.transaction.index})`),
      sql`, `
    );
    const messages = await this.#db
      .select(MESSAGE_LIST_COLUMNS)
      .from(Messages)
      .innerJoin(MessageTypes, eq(Messages.typeId, MessageTypes.id))
      .where(sql`(${Messages.height}, ${Messages.txIndex}) IN (${pairs})`)
      .orderBy(asc(Messages.index));

    return rows.map(({ transaction, datetime }) =>
      toSummary(
        transaction,
        datetime,
        messages.filter(message => message.height === transaction.height && message.txIndex === transaction.index)
      )
    );
  }

  async getByHash(hash: string): Promise<TransactionDetail | null> {
    const [row] = await this.#db
      .select({ transaction: Transactions, datetime: Blocks.datetime })
      .from(Transactions)
      .innerJoin(Blocks, eq(Blocks.height, Transactions.height))
      .where(eq(Transactions.hash, Buffer.from(hash, "hex")))
      .limit(1);
    if (!row) {
      return null;
    }

    const { transaction, datetime } = row;
    const [messages, events] = await Promise.all([
      this.#db
        .select({ index: Messages.index, type: MessageTypes.type, body: Messages.body })
        .from(Messages)
        .innerJoin(MessageTypes, eq(Messages.typeId, MessageTypes.id))
        .where(and(eq(Messages.height, transaction.height), eq(Messages.txIndex, transaction.index)))
        .orderBy(asc(Messages.index)),
      this.#readEvents(transaction.height, transaction.index)
    ]);
    const rawMessages = messages.some(message => message.body === null) ? await this.#rawMessages.read(transaction.height, transaction.index) : null;

    return {
      ...toSummary(transaction, datetime, []),
      feePayer: transaction.feePayer,
      feeGranter: transaction.feeGranter,
      timeoutHeight: transaction.timeoutHeight,
      signers: transaction.signers,
      messages: messages.map(message => {
        const data = message.body === null ? this.#decodeUnstoredBody(message, rawMessages) : toProtoJson(this.#registry, message.type, message.body);
        return {
          index: message.index,
          type: message.type,
          amount: deriveMessageAmount(message.type, amountFieldsOf(message.body), transaction.code === 0),
          data,
          relatedDeployment: findRelatedDeployment(message.type, data) ?? findRelatedDeployment(message.type, message.body)
        };
      }),
      events
    };
  }

  /** The event log is stored per block and compressed, so the block's row is read by its key and only this transaction's events are kept. */
  async #readEvents(height: number, txIndex: number): Promise<ExplorerEvent[]> {
    const [row] = await this.#db.select({ events: BlockEvents.events }).from(BlockEvents).where(eq(BlockEvents.height, height));
    if (!row) {
      return [];
    }
    return decodeEventLog(row.events).transactions.find(transaction => transaction.index === txIndex)?.events ?? [];
  }

  #decodeUnstoredBody(message: { index: number; type: string }, rawMessages: RawMessage[] | null): unknown {
    const rawMessage = rawMessages?.[message.index];
    return rawMessage?.typeUrl === message.type ? rawMessageToProtoJson(this.#registry, rawMessage) : null;
  }
}

function toSummary(transaction: TransactionRow, datetime: Date, messages: MessageRow[]): TransactionSummary {
  return {
    ...toBlockTransaction(transaction, messages),
    height: transaction.height,
    datetime: datetime.toISOString(),
    codespace: transaction.codespace
  };
}

function amountFieldsOf(body: unknown): { amount: unknown; deposit: unknown } {
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  return { amount: record.amount, deposit: record.deposit };
}
