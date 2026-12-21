import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { Blocks } from "@src/db/schema";

const NO_SUCH_HEIGHT = sql`9223372036854775807`;

/** Block times only grow with height, so a window of block time is a range of heights; a time past the newest block bounds nothing. */
export function firstHeightAtOrAfter(time: Date): SQL {
  return sql`COALESCE((
    SELECT ${Blocks.height} FROM ${Blocks} WHERE ${Blocks.datetime} >= ${time.toISOString()}::timestamptz ORDER BY ${Blocks.datetime} LIMIT 1
  ), ${NO_SUCH_HEIGHT})`;
}
