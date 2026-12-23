import { and, desc, eq, gt, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { AccountBalances, Accounts, Tokens } from "@src/db/schema";
import { readModulesUnderReplay } from "@src/pipeline/module-replay/replay-markers";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

export type TokenRow = typeof Tokens.$inferSelect;

export interface TokenHolder {
  address: string;
  amount: string;
}

/** What the `tokens` job last found out about each token: where it came from, how many accounts hold it and its price. */
@singleton()
export class TokensRepository {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list(): Promise<TokenRow[]> {
    return this.#db.select().from(Tokens);
  }

  async listHolders(denom: string, limit: number): Promise<TokenHolder[]> {
    return this.#db
      .select({ address: Accounts.address, amount: AccountBalances.amount })
      .from(AccountBalances)
      .innerJoin(Accounts, eq(Accounts.id, AccountBalances.accountId))
      .where(and(eq(AccountBalances.denom, denom), gt(AccountBalances.amount, "0")))
      .orderBy(desc(AccountBalances.amount), Accounts.address)
      .limit(limit);
  }

  /** Replaces the paths and holder counts; a price is only replaced by a newer one. Returns null while a replay is rebuilding the balances. */
  async save(input: { paths: Map<string, string>; pricesUsd: Map<string, number>; time: Date }): Promise<number | null> {
    return this.#db.transaction(async tx => {
      await tx.execute(sql`LOCK TABLE ${AccountBalances} IN ACCESS SHARE MODE`);
      if ((await readModulesUnderReplay(tx)).includes("balance")) return null;

      const holderCounts = await tx.execute<{ denom: string; count: number }>(
        sql`SELECT ${AccountBalances.denom} AS denom, count(*)::integer AS count FROM ${AccountBalances} WHERE ${AccountBalances.amount} > 0 GROUP BY 1`
      );
      const countByDenom = new Map(holderCounts.map(({ denom, count }) => [denom, count]));
      const denoms = [...new Set([...input.paths.keys(), ...input.pricesUsd.keys(), ...countByDenom.keys()])];
      if (denoms.length === 0) return 0;

      await tx.update(Tokens).set({ holderCount: 0 });
      await tx
        .insert(Tokens)
        .values(
          denoms.map(denom => {
            const price = input.pricesUsd.get(denom);
            return {
              denom,
              path: input.paths.get(denom) ?? null,
              holderCount: countByDenom.get(denom) ?? 0,
              priceUsd: price === undefined ? null : String(price),
              pricedAt: price === undefined ? null : input.time
            };
          })
        )
        .onConflictDoUpdate({
          target: Tokens.denom,
          set: {
            path: sql`coalesce(excluded.path, ${Tokens.path})`,
            holderCount: sql`excluded.holder_count`,
            priceUsd: sql`coalesce(excluded.price_usd, ${Tokens.priceUsd})`,
            pricedAt: sql`coalesce(excluded.priced_at, ${Tokens.pricedAt})`
          }
        });
      return denoms.length;
    });
  }
}
