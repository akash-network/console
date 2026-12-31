import { desc, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks } from "@src/db/schema";
import type { BlockStats } from "@src/http-schemas/blocks.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { firstHeightAtOrAfter } from "@src/services/block-time/first-height-at-or-after";

const DAY_MS = 86_400_000;

interface WindowRow extends Record<string, unknown> {
  blockCount: number;
  transactionCount: number;
  seconds: number;
}

/** Counts the 24 hours up to the newest indexed block rather than up to now, so an indexer that lags still reports a full day. */
@singleton()
export class BlockStatsService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async get(): Promise<BlockStats> {
    const [latest] = await this.#db.select({ height: Blocks.height, datetime: Blocks.datetime }).from(Blocks).orderBy(desc(Blocks.height)).limit(1);
    if (!latest) return null;

    const [window] = await this.#db.execute<WindowRow>(sql`
      SELECT
        count(*)::integer AS "blockCount",
        sum(${Blocks.txCount})::integer AS "transactionCount",
        extract(epoch FROM max(${Blocks.datetime}) - min(${Blocks.datetime}))::float8 AS seconds
      FROM ${Blocks}
      WHERE ${Blocks.height} >= ${firstHeightAtOrAfter(new Date(latest.datetime.getTime() - DAY_MS))} AND ${Blocks.height} <= ${latest.height}
    `);

    return {
      latestHeight: latest.height,
      latestDatetime: latest.datetime.toISOString(),
      blockCount: window.blockCount,
      transactionCount: window.transactionCount,
      averageBlockSeconds: window.blockCount > 1 ? window.seconds / (window.blockCount - 1) : null
    };
  }
}
