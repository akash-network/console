import type { SQL, SQLWrapper } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { DailyPrices } from "@src/db/schema";

/** An amount of a micro denom in millionths of a dollar: uakt at the AKT close of the day `time` falls on, uusdc and uact at par, and null without such a close or for any other denom. */
export function microUsdOf(amount: SQLWrapper, denom: SQLWrapper, time: SQLWrapper): SQL<number | null> {
  return sql<number | null>`(CASE
    WHEN ${denom} IN ('uusdc', 'uact') THEN ${amount}
    WHEN ${denom} = 'uakt' THEN ${amount} * (
      SELECT ${DailyPrices.price} FROM ${DailyPrices} WHERE ${DailyPrices.denom} = 'uakt' AND ${DailyPrices.date} = (${time} AT TIME ZONE 'UTC')::date
    )
  END)::double precision`.mapWith(Number);
}
