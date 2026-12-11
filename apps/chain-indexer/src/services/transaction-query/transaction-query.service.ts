import { and, asc, desc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { TransactionDetail, TransactionSummary } from "@src/http-schemas/transactions.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { Registry } from "@src/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import { deriveMessageAmount } from "@src/services/transaction-mapping/message-amount";
import { toProtoJson } from "@src/services/transaction-mapping/message-proto-json";
import { findRelatedDeployment } from "@src/services/transaction-mapping/related-deployment";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

type TransactionRow = typeof Transactions.$inferSelect;

interface AmountMessageRow {
  height: number;
  txIndex: number;
  index: number;
  type: string;
  amount: unknown;
  deposit: unknown;
}

/**
 * Read side of `cosmos.transactions`: the latest transactions walk the primary key backwards, and a transaction by hash is one
 * hash-index lookup; messages follow by key prefix. The list reads only the two body fields an amount can come from, not whole bodies.
 */
@singleton()
export class TransactionQueryService {
  readonly #db: ChainDatabase;
  readonly #registry: Registry;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(TYPE_REGISTRY) registry: Registry) {
    this.#db = db;
    this.#registry = registry;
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
    const messages: AmountMessageRow[] = await this.#db
      .select({
        height: Messages.height,
        txIndex: Messages.txIndex,
        index: Messages.index,
        type: MessageTypes.type,
        amount: sql<unknown>`${Messages.body} -> 'amount'`,
        deposit: sql<unknown>`${Messages.body} -> 'deposit'`
      })
      .from(Messages)
      .innerJoin(MessageTypes, eq(Messages.typeId, MessageTypes.id))
      .where(sql`(${Messages.height}, ${Messages.txIndex}) IN (${pairs})`)
      .orderBy(asc(Messages.index));

    return rows.map(({ transaction, datetime }) => ({
      ...toSummaryFields(transaction, datetime),
      messages: messages
        .filter(message => message.height === transaction.height && message.txIndex === transaction.index)
        .map(message => ({ index: message.index, type: message.type, amount: deriveMessageAmount(message.type, message, transaction.code === 0) }))
    }));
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
    const messages = await this.#db
      .select({ index: Messages.index, type: MessageTypes.type, body: Messages.body })
      .from(Messages)
      .innerJoin(MessageTypes, eq(Messages.typeId, MessageTypes.id))
      .where(and(eq(Messages.height, transaction.height), eq(Messages.txIndex, transaction.index)))
      .orderBy(asc(Messages.index));

    return {
      ...toSummaryFields(transaction, datetime),
      feePayer: transaction.feePayer,
      feeGranter: transaction.feeGranter,
      signers: transaction.signers,
      messages: messages.map(message => {
        const data = toProtoJson(this.#registry, message.type, message.body);
        return {
          index: message.index,
          type: message.type,
          amount: deriveMessageAmount(message.type, amountFieldsOf(message.body), transaction.code === 0),
          data,
          relatedDeployment: findRelatedDeployment(message.type, data) ?? findRelatedDeployment(message.type, message.body)
        };
      })
    };
  }
}

function toSummaryFields(transaction: TransactionRow, datetime: Date): Omit<TransactionSummary, "messages"> {
  return {
    height: transaction.height,
    index: transaction.index,
    datetime: datetime.toISOString(),
    hash: toHex(transaction.hash),
    code: transaction.code,
    codespace: transaction.codespace,
    error: transaction.errorLog,
    gasUsed: transaction.gasUsed,
    gasWanted: transaction.gasWanted,
    fee: transaction.fee,
    memo: transaction.memo
  };
}

function amountFieldsOf(body: unknown): { amount: unknown; deposit: unknown } {
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  return { amount: record.amount, deposit: record.deposit };
}
