import type { FeeCoin } from "@src/db/schema";
import type { BlockTransaction } from "@src/http-schemas/blocks.schema";
import type { MessageAmountFields } from "@src/services/transaction-mapping/message-amount";
import { deriveMessageAmount } from "@src/services/transaction-mapping/message-amount";

export interface MessageRow extends MessageAmountFields {
  txIndex: number;
  index: number;
  type: string;
}

export interface TransactionRow {
  index: number;
  hash: Buffer;
  code: number;
  errorLog: string | null;
  gasUsed: number;
  gasWanted: number;
  fee: FeeCoin[];
  memo: string | null;
}

/** Hashes are served as uppercase hex, the form the chain's own RPC and explorers use. */
export function toHex(bytes: Buffer): string {
  return bytes.toString("hex").toUpperCase();
}

export function groupMessagesByTransaction<Row extends MessageRow>(rows: Row[]): Map<number, Row[]> {
  const byTransaction = new Map<number, Row[]>();
  for (const row of rows) {
    const messages = byTransaction.get(row.txIndex) ?? [];
    messages.push(row);
    byTransaction.set(row.txIndex, messages);
  }
  return byTransaction;
}

export function toBlockTransaction(row: TransactionRow, messages: MessageRow[]): BlockTransaction {
  const succeeded = row.code === 0;
  return {
    index: row.index,
    hash: toHex(row.hash),
    code: row.code,
    error: row.errorLog,
    gasUsed: row.gasUsed,
    gasWanted: row.gasWanted,
    fee: row.fee,
    memo: row.memo,
    messages: messages.map(message => ({ index: message.index, type: message.type, amount: deriveMessageAmount(message.type, message, succeeded) }))
  };
}
