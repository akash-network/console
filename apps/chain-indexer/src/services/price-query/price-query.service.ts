import { and, asc, eq, gte, lte } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { DailyPrices } from "@src/db/schema";
import type { DailyPrice, ListPricesQuery } from "@src/http-schemas/prices.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

/** The daily closes the price job keeps, a row per day and denom, read as one range of the `(date, denom)` key. */
@singleton()
export class PriceQueryService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list({ denom, from, to }: ListPricesQuery): Promise<DailyPrice[]> {
    return await this.#db
      .select({ date: DailyPrices.date, price: DailyPrices.price })
      .from(DailyPrices)
      .where(
        and(eq(DailyPrices.denom, denom), from === undefined ? undefined : gte(DailyPrices.date, from), to === undefined ? undefined : lte(DailyPrices.date, to))
      )
      .orderBy(asc(DailyPrices.date));
  }
}
