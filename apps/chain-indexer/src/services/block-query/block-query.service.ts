import type { SQL } from "drizzle-orm";
import { asc, desc, eq, lt, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, Messages, MessageTypes, NetworkRollups, NetworkState, Transactions, Validators } from "@src/db/schema";
import type { BlockSummary, GetBlockResponse, ListBlocksQuery, ListedBlock } from "@src/http-schemas/blocks.schema";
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

/** Read side of `cosmos.blocks`: a page of blocks walks the primary key backwards, and a block by height is one key lookup plus its transactions by key prefix. */
@singleton()
export class BlockQueryService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  /** Both reads share one snapshot, so the network state is never ahead of the newest listed block. */
  async list({ limit, before }: ListBlocksQuery): Promise<ListedBlock[]> {
    return await this.#db.transaction(
      async tx => {
        const rows = await tx
          .select(BLOCK_WITH_PROPOSER_COLUMNS)
          .from(Blocks)
          .leftJoin(Validators, eq(Validators.hexAddress, Blocks.proposerAddress))
          .where(before === undefined ? undefined : lt(Blocks.height, before))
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

/** Each closed day and the network state keep a running count, so only the blocks after the last of them at or below the height are summed. */
function countTransactionsThrough(height: number): SQL {
  return sql`
    WITH counted AS (
      SELECT height, total FROM (
        SELECT 0::bigint AS height, 0::bigint AS total
        UNION ALL
        SELECT ${NetworkState.lastAggregatedHeight}, ${NetworkState.totalTxCount} FROM ${NetworkState} WHERE ${NetworkState.lastAggregatedHeight} <= ${height}
        UNION ALL
        (
          SELECT ${NetworkRollups.closeHeight}, ${NetworkRollups.totalTxCount} FROM ${NetworkRollups}
          WHERE ${NetworkRollups.closeHeight} <= ${height} ORDER BY ${NetworkRollups.closeHeight} DESC LIMIT 1
        )
      ) AS known
      ORDER BY height DESC
      LIMIT 1
    )
    SELECT (
      counted.total + COALESCE((SELECT sum(${Blocks.txCount}) FROM ${Blocks} WHERE ${Blocks.height} > counted.height AND ${Blocks.height} <= ${height}), 0)
    )::bigint AS total
    FROM counted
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
