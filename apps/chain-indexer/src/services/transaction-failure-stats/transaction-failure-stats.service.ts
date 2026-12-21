import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { TransactionFailureCount } from "@src/http-schemas/transaction-failure-stats.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { firstHeightAtOrAfter } from "@src/services/block-time/first-height-at-or-after";
import type { FailureStatsWindow } from "@src/services/transaction-failure-stats/failure-stats-window";

interface FailureCountRow extends Record<string, unknown> {
  codespace: string | null;
  code: number;
  message_type: string | null;
  count: number;
}

/** Failed transactions are read from the partial `transactions_failed_height_idx`, a height range of it per window, and typed by their first message's key. */
@singleton()
export class TransactionFailureStatsService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async count({ from, to }: FailureStatsWindow): Promise<TransactionFailureCount[]> {
    const rows = await this.#db.execute<FailureCountRow>(sql`
      SELECT ${Transactions.codespace} AS codespace, ${Transactions.code} AS code, ${MessageTypes.type} AS message_type, count(*)::integer AS count
      FROM ${Transactions}
      LEFT JOIN ${Messages} ON ${Messages.height} = ${Transactions.height} AND ${Messages.txIndex} = ${Transactions.index} AND ${Messages.index} = 0
      LEFT JOIN ${MessageTypes} ON ${MessageTypes.id} = ${Messages.typeId}
      WHERE ${Transactions.code} <> 0 AND ${Transactions.height} >= ${firstHeightAtOrAfter(from)} AND ${Transactions.height} < ${firstHeightAtOrAfter(to)}
      GROUP BY ${Transactions.codespace}, ${Transactions.code}, ${MessageTypes.type}
      ORDER BY count(*) DESC, ${Transactions.codespace}, ${Transactions.code}, ${MessageTypes.type}
    `);

    return rows.map(row => ({ codespace: row.codespace, code: row.code, messageType: row.message_type, count: row.count }));
  }
}
