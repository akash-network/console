import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { Blocks, NetworkRollups } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";

export interface ClosedDay extends Record<string, unknown> {
  day: string;
  first_height: string;
  close_height: string;
}

/**
 * The closed UTC days (`network_rollups` rows) after `lastDay`, oldest first, each with its range of blocks. The first rollup need not be the
 * chain's first day, since a replay can start the table later, so its first height comes from the block times.
 */
export async function listClosedDaysAfter(db: ChainDatabase, lastDay: SQL, limit: number): Promise<ClosedDay[]> {
  return await db.execute<ClosedDay>(sql`
    SELECT day::text, close_height,
           COALESCE(previous_close_height + 1, (SELECT ${Blocks.height} FROM ${Blocks} WHERE ${Blocks.datetime} >= day::timestamp AT TIME ZONE 'UTC' ORDER BY ${Blocks.datetime} LIMIT 1)) AS first_height
    FROM (
      SELECT ${NetworkRollups.date} AS day, ${NetworkRollups.closeHeight} AS close_height,
             lag(${NetworkRollups.closeHeight}) OVER (ORDER BY ${NetworkRollups.date}) AS previous_close_height
      FROM ${NetworkRollups}
    ) days
    WHERE day > COALESCE(${lastDay}, '-infinity')
    ORDER BY day
    LIMIT ${limit}
  `);
}
