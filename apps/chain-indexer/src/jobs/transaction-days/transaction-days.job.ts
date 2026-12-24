import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { inject, singleton } from "tsyringe";

import { Messages, MessageTypeDays, TransactionDays, Transactions } from "@src/db/schema";
import type { ClosedDay } from "@src/jobs/closed-days/closed-days";
import { listClosedDaysAfter } from "@src/jobs/closed-days/closed-days";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";

/** A first run folds the whole chain, so it commits in steps that each stay far under the writer statement timeout. */
export const FOLD_BATCH_DAYS = 30;

/** A block can carry a transaction whose fee is not a number, which must not stop the days after it from being counted. */
const PLAIN_AMOUNT = "^[0-9]{1,78}$";

/** Folds the transactions of every closed UTC day, oldest first: how many there were, how many failed, their gas and fees, and how many held each message type. */
@singleton()
export class TransactionDaysJob {
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("TRANSACTION_DAYS");
  }

  async run(signal: AbortSignal, batchDays = FOLD_BATCH_DAYS): Promise<void> {
    for (let days = await this.#nextDays(batchDays); days.length > 0; days = await this.#nextDays(batchDays)) {
      signal.throwIfAborted();

      await this.#db.transaction(async tx => {
        for (const day of days) {
          await foldTransactions(tx, day);
          await foldMessageTypes(tx, day);
        }
      });
      this.#logger.info({ event: "TRANSACTION_DAYS_FOLDED", firstDay: days[0].day, lastDay: days[days.length - 1].day });
    }
  }

  async #nextDays(batchDays: number): Promise<ClosedDay[]> {
    return await listClosedDaysAfter(this.#db, sql`(SELECT max(${TransactionDays.day}) FROM ${TransactionDays})`, batchDays);
  }
}

/** A sender names any gas limit, so a day's total could pass what the column can hold. */
function safeTotal(gas: PgColumn): SQL {
  return sql`LEAST(COALESCE(sum(${gas}), 0), ${Number.MAX_SAFE_INTEGER})`;
}

/** One day per statement, its heights given as values: joined to the days instead, the planner cannot tell how few blocks a day has and reads every transaction. */
function withinDay(height: PgColumn, { first_height: firstHeight, close_height: closeHeight }: ClosedDay): SQL {
  return sql`${height} >= ${firstHeight} AND ${height} <= ${closeHeight}`;
}

async function foldTransactions(tx: ChainTransaction, closedDay: ClosedDay): Promise<void> {
  await tx.execute(sql`
    INSERT INTO ${TransactionDays} (day, transaction_count, failed_count, gas_used, gas_wanted, fees)
    SELECT ${closedDay.day}::date, count(*), count(*) FILTER (WHERE ${Transactions.code} <> 0),
           ${safeTotal(Transactions.gasUsed)}, ${safeTotal(Transactions.gasWanted)},
           (
             SELECT COALESCE(jsonb_agg(jsonb_build_object('denom', paid.denom, 'amount', paid.amount::text) ORDER BY paid.denom), '[]')
             FROM (
               SELECT coin->>'denom' AS denom, sum(CASE WHEN coin->>'amount' ~ ${PLAIN_AMOUNT} THEN (coin->>'amount')::numeric END) AS amount
               FROM ${Transactions} CROSS JOIN LATERAL jsonb_array_elements(${Transactions.fee}) AS coin
               WHERE ${withinDay(Transactions.height, closedDay)}
               GROUP BY coin->>'denom'
             ) paid
             WHERE paid.amount IS NOT NULL
           )
    FROM ${Transactions}
    WHERE ${withinDay(Transactions.height, closedDay)}
    ON CONFLICT DO NOTHING
  `);
}

async function foldMessageTypes(tx: ChainTransaction, closedDay: ClosedDay): Promise<void> {
  await tx.execute(sql`
    INSERT INTO ${MessageTypeDays} (day, type_id, transaction_count, failed_count)
    SELECT ${closedDay.day}::date, held.type_id, count(*), count(*) FILTER (WHERE ${Transactions.code} <> 0)
    FROM (
      SELECT DISTINCT ${Messages.height} AS height, ${Messages.txIndex} AS tx_index, ${Messages.typeId} AS type_id
      FROM ${Messages}
      WHERE ${withinDay(Messages.height, closedDay)}
    ) held
    JOIN ${Transactions} ON ${Transactions.height} = held.height AND ${Transactions.index} = held.tx_index AND ${withinDay(Transactions.height, closedDay)}
    GROUP BY held.type_id
    ON CONFLICT DO NOTHING
  `);
}
