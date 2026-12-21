import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { GpuDailyPrices } from "@src/db/schema";
import type { GpuPriceDay, GpuPriceModel, GpuPriceStats } from "@src/http-schemas/gpu-prices.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { GpuPriceHistoryWindow } from "@src/services/gpu-prices/gpu-price-history-window";

type GpuPriceRow = typeof GpuDailyPrices.$inferSelect;

interface LatestDayRow extends GpuPriceRow, Record<string, unknown> {
  first_date: string;
}

/** Reads the daily gpu price index the `gpu-prices` job folds. */
@singleton()
export class GpuPricesService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async history({ model, from, to }: GpuPriceHistoryWindow): Promise<GpuPriceDay[]> {
    const rows = await this.#db
      .select()
      .from(GpuDailyPrices)
      .where(sql`${GpuDailyPrices.gpu} = ${model} AND ${GpuDailyPrices.date} BETWEEN ${from} AND ${to}`)
      .orderBy(GpuDailyPrices.date);

    return [...Map.groupBy(rows, row => row.date)].map(([date, dayRows]) => toDay(date, dayRows));
  }

  /** Each gpu's rows of the last day it had a lease or a bid, in one statement so a day the job folds meanwhile never shows half. */
  async models(): Promise<GpuPriceModel[]> {
    const rows = await this.#db.execute<LatestDayRow>(sql`
      SELECT ${GpuDailyPrices.gpu} AS gpu, ${GpuDailyPrices.date}::text AS date, ${GpuDailyPrices.kind} AS kind, ${GpuDailyPrices.vendor} AS vendor,
             ${GpuDailyPrices.model} AS model, ${GpuDailyPrices.ram} AS ram, ${GpuDailyPrices.interface} AS interface,
             ${GpuDailyPrices.count} AS count, ${GpuDailyPrices.gpuUnits}::integer AS "gpuUnits", ${GpuDailyPrices.min} AS min, ${GpuDailyPrices.p25} AS p25,
             ${GpuDailyPrices.median} AS median, ${GpuDailyPrices.p75} AS p75, ${GpuDailyPrices.max} AS max,
             ${GpuDailyPrices.weightedAverage} AS "weightedAverage", seen.first_date
      FROM (
        SELECT ${GpuDailyPrices.gpu} AS gpu, min(${GpuDailyPrices.date})::text AS first_date, max(${GpuDailyPrices.date}) AS last_date
        FROM ${GpuDailyPrices}
        GROUP BY ${GpuDailyPrices.gpu}
      ) seen
      INNER JOIN ${GpuDailyPrices} ON ${GpuDailyPrices.gpu} = seen.gpu AND ${GpuDailyPrices.date} = seen.last_date
      ORDER BY ${GpuDailyPrices.gpu}
    `);

    return [...Map.groupBy(rows, row => row.gpu)].map(([gpu, latestRows]) => {
      const [row] = latestRows;
      return {
        model: gpu,
        vendor: row.vendor,
        name: row.model,
        ram: row.ram,
        interface: row.interface,
        firstDate: row.first_date,
        latest: toDay(row.date, latestRows)
      };
    });
  }
}

function toDay(date: string, rows: GpuPriceRow[]): GpuPriceDay {
  const statsOf = (kind: GpuPriceRow["kind"]) => {
    const row = rows.find(candidate => candidate.kind === kind);
    return row ? toStats(row) : null;
  };
  return { date, leases: statsOf("lease"), bids: statsOf("bid") };
}

function toStats(row: GpuPriceRow): GpuPriceStats {
  return {
    count: row.count,
    gpuUnits: row.gpuUnits,
    min: toMicroUsd(row.min),
    p25: toMicroUsd(row.p25),
    median: toMicroUsd(row.median),
    p75: toMicroUsd(row.p75),
    max: toMicroUsd(row.max),
    weightedAverage: toMicroUsd(row.weightedAverage)
  };
}

function toMicroUsd(usd: number): number {
  return Math.round(usd * 1_000_000) / 1_000_000;
}
