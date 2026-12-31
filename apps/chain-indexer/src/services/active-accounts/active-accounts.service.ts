import { asc } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { ActiveAccountCounts } from "@src/db/schema";
import type { ActiveAccounts } from "@src/http-schemas/active-accounts.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { toActiveAccountPoints } from "@src/services/active-accounts/active-account-points";

/** How many accounts used the chain, day by day, as counted by the `active-accounts` job. One row per day of the chain, few enough to read them all. */
@singleton()
export class ActiveAccountsService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list(days: number): Promise<ActiveAccounts> {
    const counts = await this.#db.select().from(ActiveAccountCounts).orderBy(asc(ActiveAccountCounts.day));

    return { startsOn: counts[0]?.day ?? null, points: toActiveAccountPoints(counts, days) };
  }
}
