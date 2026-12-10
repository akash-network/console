import type { SQL } from "drizzle-orm";
import { asc, desc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, Messages, MessageTypes, NetworkState, Transactions, Validators } from "@src/db/schema";
import type { BlockSummary, GetBlockResponse, ListedBlock } from "@src/http-schemas/blocks.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { withRunningTransactionTotals } from "@src/services/block-query/running-transaction-totals";
import { MESSAGE_LIST_COLUMNS } from "@src/services/transaction-mapping/message-list-columns";
import { groupMessagesByTransaction, toBlockTransaction, toHex } from "@src/services/transaction-mapping/transaction-mapping";

const BLOCK_WITH_PROPOSER_COLUMNS = {
  block: Blocks,
  operatorAddress: Validators.operatorAddress,
  accountAddress: Validators.accountAddress,
  moniker: Validators.moniker,
  avatarUrl: Validators.keybaseAvatarUrl
};

interface BlockRow {
  block: typeof Blocks.$inferSelect;
  operatorAddress: string | null;
  accountAddress: string | null;
  moniker: string | null;
  avatarUrl: string | null;
}

/** Read side of `cosmos.blocks`: the latest blocks walk the primary key backwards, and a block by height is one key lookup plus its transactions by key prefix. */
@singleton()
export class BlockQueryService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  /** Both reads share one snapshot, so the network state is never ahead of the newest listed block. */
  async listLatest(limit: number): Promise<ListedBlock[]> {
    return await this.#db.transaction(
      async tx => {
        const rows = await tx
          .select(BLOCK_WITH_PROPOSER_COLUMNS)
          .from(Blocks)
          .leftJoin(Validators, eq(Validators.hexAddress, Blocks.proposerAddress))
          .orderBy(desc(Blocks.height))
          .limit(limit);
        if (rows.length === 0) {
          return [];
        }

        const [count] = await tx.execute<{ total: string }>(countTransactionsThrough(rows[0].block.height));
        return withRunningTransactionTotals(rows.map(toSummary), Number(count.total));
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  async getByHeight(height: number): Promise<GetBlockResponse["data"] | null> {
    const [row] = await this.#db
      .select(BLOCK_WITH_PROPOSER_COLUMNS)
      .from(Blocks)
      .leftJoin(Validators, eq(Validators.hexAddress, Blocks.proposerAddress))
      .where(eq(Blocks.height, height));

    if (!row) {
      return null;
    }

    const [transactions, messages] = await Promise.all([
      this.#db.select().from(Transactions).where(eq(Transactions.height, height)).orderBy(asc(Transactions.index)),
      this.#db
        .select(MESSAGE_LIST_COLUMNS)
        .from(Messages)
        .innerJoin(MessageTypes, eq(Messages.typeId, MessageTypes.id))
        .where(eq(Messages.height, height))
        .orderBy(asc(Messages.txIndex), asc(Messages.index))
    ]);
    const messagesByTransaction = groupMessagesByTransaction(messages);

    return {
      ...toSummary(row),
      parentHash: row.block.parentHash ? toHex(row.block.parentHash) : null,
      transactions: transactions.map(transaction => toBlockTransaction(transaction, messagesByTransaction.get(transaction.index) ?? []))
    };
  }
}

/** The network state keeps the running count as of the block it last aggregated, so only the blocks after that one are summed. */
function countTransactionsThrough(height: number): SQL {
  return sql`
    WITH state AS (
      SELECT COALESCE(max(${NetworkState.lastAggregatedHeight}), 0) AS height, COALESCE(max(${NetworkState.totalTxCount}), 0) AS total
      FROM ${NetworkState}
    )
    SELECT (
      state.total + COALESCE((SELECT sum(${Blocks.txCount}) FROM ${Blocks} WHERE ${Blocks.height} > state.height AND ${Blocks.height} <= ${height}), 0)
    )::bigint AS total
    FROM state
  `;
}

function toSummary(row: BlockRow): BlockSummary {
  return {
    height: row.block.height,
    datetime: row.block.datetime.toISOString(),
    hash: toHex(row.block.hash),
    proposer: {
      address: row.block.proposerAddress,
      operatorAddress: row.operatorAddress,
      accountAddress: row.accountAddress,
      moniker: row.moniker,
      avatarUrl: row.avatarUrl
    },
    transactionCount: row.block.txCount
  };
}
