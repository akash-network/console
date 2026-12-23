import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, BalanceChanges, Blocks } from "@src/db/schema";
import type { AddressBalanceDays, ListAddressBalanceDaysQuery } from "@src/http-schemas/address-balance-ledger.schema";
import { addDays, listShownDays, toUtcDay } from "@src/lib/shown-days/shown-days";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { firstHeightAtOrAfter } from "@src/services/block-time/first-height-at-or-after";

/** The balance an address ended each day with: one lookup in the ledger per day shown, however many changes the address has. */
@singleton()
export class AddressBalanceDaysService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list(address: string, { denom, days }: ListAddressBalanceDaysQuery): Promise<AddressBalanceDays> {
    const [[account], [latestBlock]] = await Promise.all([
      this.#db.select({ id: Accounts.id }).from(Accounts).where(eq(Accounts.address, address)),
      this.#db.select({ datetime: Blocks.datetime }).from(Blocks).orderBy(desc(Blocks.height)).limit(1)
    ]);
    const firstChangeDay = account && (await this.#findFirstChangeDay(account.id, denom));
    if (!account || !latestBlock || !firstChangeDay) {
      return { denom, points: [] };
    }

    const last = toUtcDay(latestBlock.datetime);
    const requested = addDays(last, 1 - days);
    const shownDays = listShownDays(requested > firstChangeDay ? requested : firstChangeDay, last);
    return { denom, points: await this.#readBalances(account.id, denom, shownDays) };
  }

  /** A genesis balance sits below the first block, so its day is the first block's. */
  async #findFirstChangeDay(accountId: number, denom: string): Promise<string | undefined> {
    const [change] = await this.#db
      .select({ height: BalanceChanges.height })
      .from(BalanceChanges)
      .where(and(eq(BalanceChanges.accountId, accountId), eq(BalanceChanges.denom, denom)))
      .orderBy(asc(BalanceChanges.height))
      .limit(1);
    const [block] = change
      ? await this.#db.select({ datetime: Blocks.datetime }).from(Blocks).where(gte(Blocks.height, change.height)).orderBy(asc(Blocks.height)).limit(1)
      : [];
    return block && toUtcDay(block.datetime);
  }

  /** Finds the height of the day's last change first, off the index alone, because looking for the change itself lets the planner walk every other token's changes. */
  async #readBalances(accountId: number, denom: string, days: string[]): Promise<AddressBalanceDays["points"]> {
    const endHeights = sql.join(
      days.map(day => sql`(${day}, ${firstHeightAtOrAfter(new Date(addDays(day, 1)))}::bigint)`),
      sql`, `
    );

    return await this.#db.execute<{ day: string; balance: string }>(sql`
      SELECT days.day, last_change.balance_after::text AS balance
      FROM (VALUES ${endHeights}) AS days (day, end_height)
      CROSS JOIN LATERAL (
        SELECT height FROM ${BalanceChanges}
        WHERE account_id = ${accountId} AND denom = ${denom} AND height < days.end_height
        ORDER BY height DESC LIMIT 1
      ) last_height
      CROSS JOIN LATERAL (
        SELECT balance_after FROM ${BalanceChanges}
        WHERE account_id = ${accountId} AND denom = ${denom} AND height = last_height.height
        ORDER BY event_index DESC LIMIT 1
      ) last_change
      ORDER BY days.day
    `);
  }
}
