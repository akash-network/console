import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, ActiveAccountCounts, ActiveAccountDays, Blocks, NetworkRollups, Transactions } from "@src/db/schema";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";

/** A first run folds the whole chain, so it commits in steps that each stay far under the writer statement timeout. */
export const FOLD_BATCH_DAYS = 30;

interface ClosedDay extends Record<string, unknown> {
  day: string;
  first_height: string;
  close_height: string;
}

/** Folds the signers of every closed UTC day (a `network_rollups` row), oldest first, and counts the accounts active in the 1, 7 and 30 days up to it. */
@singleton()
export class ActiveAccountsJob {
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("ACTIVE_ACCOUNTS");
  }

  async run(signal: AbortSignal, batchDays = FOLD_BATCH_DAYS): Promise<void> {
    for (let days = await this.#nextDays(batchDays); days.length > 0; days = await this.#nextDays(batchDays)) {
      signal.throwIfAborted();
      const firstDay = days[0].day;
      const lastDay = days[days.length - 1].day;

      await this.#db.transaction(async tx => {
        for (const day of days) await foldSigners(tx, day);
        await countActiveAccounts(tx, firstDay, lastDay);
      });
      this.#logger.info({ event: "ACTIVE_ACCOUNTS_FOLDED", firstDay, lastDay });
    }
  }

  /** The first rollup need not be the chain's first day, since a replay can start the table later, so its first height comes from the block times. */
  async #nextDays(batchDays: number): Promise<ClosedDay[]> {
    return await this.#db.execute<ClosedDay>(sql`
      SELECT day::text, close_height,
             COALESCE(previous_close_height + 1, (SELECT ${Blocks.height} FROM ${Blocks} WHERE ${Blocks.datetime} >= day::timestamp AT TIME ZONE 'UTC' ORDER BY ${Blocks.datetime} LIMIT 1)) AS first_height
      FROM (
        SELECT ${NetworkRollups.date} AS day, ${NetworkRollups.closeHeight} AS close_height,
               lag(${NetworkRollups.closeHeight}) OVER (ORDER BY ${NetworkRollups.date}) AS previous_close_height
        FROM ${NetworkRollups}
      ) days
      WHERE day > COALESCE((SELECT max(${ActiveAccountCounts.day}) FROM ${ActiveAccountCounts}), '-infinity')
      ORDER BY day
      LIMIT ${batchDays}
    `);
  }
}

/** One day per statement, its heights given as values: joined to the days instead, the planner cannot tell how few blocks a day has and reads every transaction. */
async function foldSigners(tx: ChainTransaction, { day, first_height: firstHeight, close_height: closeHeight }: ClosedDay): Promise<void> {
  await tx.execute(sql`
    INSERT INTO ${ActiveAccountDays} (account_id, day)
    SELECT ${Accounts.id}, ${day}::date
    FROM ${Accounts}
    WHERE ${Accounts.address} = ANY (ARRAY(
      SELECT DISTINCT signer->>'address'
      FROM ${Transactions} CROSS JOIN LATERAL jsonb_array_elements(${Transactions.signers}) AS signer
      WHERE ${Transactions.height} >= ${firstHeight} AND ${Transactions.height} <= ${closeHeight}
    ))
    ON CONFLICT DO NOTHING
  `);
}

async function countActiveAccounts(tx: ChainTransaction, firstDay: string, lastDay: string): Promise<void> {
  await tx.execute(sql`
    INSERT INTO ${ActiveAccountCounts} (day, daily, weekly, monthly, first_seen)
    SELECT days.day,
           count(*) FILTER (WHERE active.last_day = days.day),
           count(*) FILTER (WHERE active.last_day > days.day - 7),
           count(active.account_id),
           count(*) FILTER (
             WHERE active.last_day = days.day AND active.first_day = days.day
               AND NOT EXISTS (
                 SELECT FROM ${ActiveAccountDays} earlier WHERE earlier.account_id = active.account_id AND earlier.day < days.day
               )
           )
    FROM (SELECT ${NetworkRollups.date} AS day FROM ${NetworkRollups} WHERE ${NetworkRollups.date} BETWEEN ${firstDay} AND ${lastDay}) days
    LEFT JOIN LATERAL (
      SELECT ${ActiveAccountDays.accountId} AS account_id, min(${ActiveAccountDays.day}) AS first_day, max(${ActiveAccountDays.day}) AS last_day
      FROM ${ActiveAccountDays}
      WHERE ${ActiveAccountDays.day} > days.day - 30 AND ${ActiveAccountDays.day} <= days.day
      GROUP BY ${ActiveAccountDays.accountId}
    ) active ON true
    GROUP BY days.day
    ON CONFLICT DO NOTHING
  `);
}
