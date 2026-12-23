import { asc, desc, eq, sql, sum } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { MessageTypeDays, MessageTypes, TransactionDays } from "@src/db/schema";
import type { MessageTypeCount, TransactionHistory } from "@src/http-schemas/transaction-stats.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { toTransactionDayPoints } from "@src/services/transaction-stats/transaction-day-points";

/** The transactions per day as folded by the `transaction-days` job, which leaves few enough rows to read them all. */
@singleton()
export class TransactionStatsService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async listDays(days: number): Promise<TransactionHistory> {
    const counted = await this.#db.select().from(TransactionDays).orderBy(asc(TransactionDays.day));

    return { startsOn: counted[0]?.day ?? null, points: toTransactionDayPoints(counted, days) };
  }

  /** Every type the closed days held, the most used of late first. */
  async listMessageTypes(days: number): Promise<MessageTypeCount[]> {
    const isRecent = sql`${MessageTypeDays.day} > (SELECT max(${TransactionDays.day}) FROM ${TransactionDays}) - ${days}::integer`;
    const recentTransactionCount = sql<number>`COALESCE(sum(${MessageTypeDays.transactionCount}) FILTER (WHERE ${isRecent}), 0)`.mapWith(Number);
    const transactionCount = sum(MessageTypeDays.transactionCount).mapWith(Number);

    return await this.#db
      .select({
        type: MessageTypes.type,
        transactionCount,
        failedCount: sum(MessageTypeDays.failedCount).mapWith(Number),
        recentTransactionCount,
        recentFailedCount: sql<number>`COALESCE(sum(${MessageTypeDays.failedCount}) FILTER (WHERE ${isRecent}), 0)`.mapWith(Number)
      })
      .from(MessageTypeDays)
      .innerJoin(MessageTypes, eq(MessageTypes.id, MessageTypeDays.typeId))
      .groupBy(MessageTypes.type)
      .orderBy(desc(recentTransactionCount), desc(transactionCount), asc(MessageTypes.type));
  }
}
