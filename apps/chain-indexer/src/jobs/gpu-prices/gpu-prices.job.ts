import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { getTableConfig } from "drizzle-orm/pg-core";
import { inject, singleton } from "tsyringe";

import {
  Bids,
  DailyPrices,
  DeploymentGroupResources,
  DeploymentGroups,
  Deployments,
  GpuDailyPrices,
  GpuPriceFoldedDays,
  Leases,
  NetworkRollups
} from "@src/db/schema";
import type { FoldResult, FoldWindow } from "@src/jobs/gpu-prices/gpu-price-fold";
import { foldGpuPrices } from "@src/jobs/gpu-prices/gpu-price-fold";
import { MODULE_OWNERSHIP } from "@src/pipeline/module-replay/module-tables";
import { readModulesUnderReplay } from "@src/pipeline/module-replay/replay-markers";
import type { EnvConfig } from "@src/providers/app-config.provider";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";

/** A month of days scans the bids once per batch, so a first run over the whole chain commits in steps that each stay far under the writer statement timeout. */
export const FOLD_BATCH_DAYS = 30;

const WRITTEN_TABLES = new Set<PgTable>([GpuDailyPrices, GpuPriceFoldedDays]);
const READ_TABLES = new Set<PgTable>([Leases, Bids, DeploymentGroupResources, DeploymentGroups, Deployments, NetworkRollups]);

interface WindowRow extends Record<string, unknown> {
  first_date: string | null;
  last_date: string | null;
}

interface RunProgress {
  startDate: string | null;
  lastFoldedDate: string | null;
  days: number;
  restatedDays: number;
  rows: number;
}

/**
 * Folds the gpu prices of every closed UTC day (a `network_rollups` row) into `gpu_daily_prices`, oldest first, then folds again
 * the days whose AKT close moved since, so the history converts every uakt price at its own day's close.
 */
@singleton()
export class GpuPricesJob {
  readonly #db: ChainDatabase;
  readonly #config: EnvConfig;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(APP_CONFIG) config: EnvConfig, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#config = config;
    this.#logger = logger;
    this.#logger.setContext("GPU_PRICES");
  }

  async run(signal: AbortSignal): Promise<void> {
    const startDate = await readLastFoldedDate(this.#db);
    const progress: RunProgress = { startDate, lastFoldedDate: startDate, days: 0, restatedDays: 0, rows: 0 };

    for (let window = await this.#nextNewWindow(progress.lastFoldedDate); window; window = await this.#nextNewWindow(progress.lastFoldedDate)) {
      signal.throwIfAborted();
      const folded = await this.#fold(window, progress.lastFoldedDate);
      if (folded === null) return this.#logReset(progress);
      progress.days += folded.days;
      progress.rows += folded.rows;
      progress.lastFoldedDate = window.lastDate;
    }

    for (let window = await this.#nextRestatedWindow(null); window; window = await this.#nextRestatedWindow(window.lastDate)) {
      signal.throwIfAborted();
      const folded = await this.#fold(window, progress.lastFoldedDate);
      if (folded === null) return this.#logReset(progress);
      progress.restatedDays += folded.days;
      progress.rows += folded.rows;
    }

    this.#logger.info({
      event: "GPU_PRICES_FOLDED",
      fromDate: progress.startDate,
      toDate: progress.lastFoldedDate,
      days: progress.days,
      restatedDays: progress.restatedDays,
      rows: progress.rows
    });
  }

  /** Returns null, folding nothing, when an akash reset has taken over the tables since the run read where it stood. */
  async #fold(window: FoldWindow, expectedLastFoldedDate: string | null): Promise<FoldResult | null> {
    return await this.#db.transaction(async tx => {
      await lockInResetOrder(tx);
      if ((await readModulesUnderReplay(tx)).includes("akash")) return null;
      if ((await readLastFoldedDate(tx)) !== expectedLastFoldedDate) return null;
      return await foldGpuPrices(tx, window, { pricingBotAddress: this.#config.PRICING_BOT_ADDRESS });
    });
  }

  async #nextNewWindow(lastFoldedDate: string | null): Promise<FoldWindow | null> {
    const after = lastFoldedDate === null ? sql`` : sql`WHERE ${NetworkRollups.date} > ${lastFoldedDate}`;
    return await this.#readWindow(
      sql`SELECT ${NetworkRollups.date} AS date FROM ${NetworkRollups} ${after} ORDER BY ${NetworkRollups.date} LIMIT ${FOLD_BATCH_DAYS}`
    );
  }

  /** The batch of folded days from the oldest one past `after` whose AKT close no longer matches the close it was converted at. */
  async #nextRestatedWindow(after: string | null): Promise<FoldWindow | null> {
    const pastPreviousWindow = after === null ? sql`` : sql`AND ${GpuPriceFoldedDays.date} > ${after}`;
    return await this.#readWindow(sql`
      SELECT ${GpuPriceFoldedDays.date} AS date FROM ${GpuPriceFoldedDays}
      WHERE ${GpuPriceFoldedDays.date} >= (
        SELECT min(${GpuPriceFoldedDays.date}) FROM ${GpuPriceFoldedDays}
        INNER JOIN ${DailyPrices} ON ${DailyPrices.date} = ${GpuPriceFoldedDays.date} AND ${DailyPrices.denom} = 'uakt'
        WHERE ${DailyPrices.price} IS DISTINCT FROM ${GpuPriceFoldedDays.aktPriceUsed} ${pastPreviousWindow}
      )
      ORDER BY ${GpuPriceFoldedDays.date} LIMIT ${FOLD_BATCH_DAYS}
    `);
  }

  async #readWindow(dates: SQL): Promise<FoldWindow | null> {
    const [window] = await this.#db.execute<WindowRow>(sql`SELECT min(date)::text AS first_date, max(date)::text AS last_date FROM (${dates}) dates`);
    return window.first_date && window.last_date ? { firstDate: window.first_date, lastDate: window.last_date } : null;
  }

  #logReset({ startDate, lastFoldedDate, rows }: RunProgress): void {
    this.#logger.info({ event: "GPU_PRICES_RESET_DURING_RUN", fromDate: startDate, stoppedAtDate: lastFoldedDate, rows });
  }
}

async function readLastFoldedDate(executor: ChainDatabase | ChainTransaction): Promise<string | null> {
  const [row] = await executor.execute<{ date: string | null }>(sql`SELECT max(${GpuPriceFoldedDays.date})::text AS date FROM ${GpuPriceFoldedDays}`);
  return row.date;
}

/** Takes the tables in the order an akash reset truncates them, so the two cannot deadlock. */
async function lockInResetOrder(tx: ChainTransaction): Promise<void> {
  for (const table of MODULE_OWNERSHIP.akash.tables) {
    const mode = WRITTEN_TABLES.has(table) ? "ROW EXCLUSIVE" : READ_TABLES.has(table) ? "ACCESS SHARE" : null;
    if (mode === null) continue;
    const { schema, name } = getTableConfig(table);
    await tx.execute(sql.raw(`LOCK TABLE "${schema}"."${name}" IN ${mode} MODE`));
  }
}
