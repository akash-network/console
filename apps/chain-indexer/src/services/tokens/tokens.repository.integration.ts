import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { AccountBalances, Accounts, IndexerState, Tokens } from "@src/db/schema";
import { replayStream } from "@src/pipeline/modules";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { TokensRepository } from "@src/services/tokens/tokens.repository";

const FIRST_RUN = new Date("2026-12-22T00:00:00.000Z");
const SECOND_RUN = new Date("2026-12-22T01:00:00.000Z");

describe(TokensRepository.name, () => {
  it("keeps the path, the number of accounts with a balance and the price of every token", async () => {
    const { repository, read } = await setup({ alice: { uakt: 5, uact: 0 }, bob: { uakt: 7, "ibc/A": 1 } });

    const saved = await repository.save({ paths: new Map([["ibc/B", "transfer/channel-1/b"]]), pricesUsd: new Map([["uakt", 8.847e-9]]), time: FIRST_RUN });

    expect(saved).toBe(3);
    expect(await read()).toEqual([
      { denom: "ibc/A", path: null, holderCount: 1, priceUsd: null, pricedAt: null },
      { denom: "ibc/B", path: "transfer/channel-1/b", holderCount: 0, priceUsd: null, pricedAt: null },
      { denom: "uakt", path: null, holderCount: 2, priceUsd: "0.000000008847", pricedAt: FIRST_RUN }
    ]);
  });

  it("recounts on the next run and keeps a path and a price it has no newer one for", async () => {
    const { repository, db, read } = await setup({ alice: { uakt: 5, "ibc/A": 3 } });
    await repository.save({
      paths: new Map([["ibc/A", "transfer/channel-1/a"]]),
      pricesUsd: new Map([
        ["ibc/A", 2],
        ["uakt", 1]
      ]),
      time: FIRST_RUN
    });
    await db
      .update(AccountBalances)
      .set({ amount: "0" })
      .where(sql`${AccountBalances.denom} = 'ibc/A'`);

    await repository.save({ paths: new Map(), pricesUsd: new Map([["uakt", 3]]), time: SECOND_RUN });

    expect(await read()).toEqual([
      { denom: "ibc/A", path: "transfer/channel-1/a", holderCount: 0, priceUsd: "2", pricedAt: FIRST_RUN },
      { denom: "uakt", path: null, holderCount: 1, priceUsd: "3", pricedAt: SECOND_RUN }
    ]);
  });

  it("changes nothing while a replay rebuilds the balances", async () => {
    const { repository, db, read } = await setup({ alice: { uakt: 5 } });
    await db.insert(IndexerState).values({ stream: replayStream("balance"), lastHeight: 1, updatedAt: new Date() });

    expect(await repository.save({ paths: new Map(), pricesUsd: new Map(), time: FIRST_RUN })).toBeNull();
    expect(await read()).toEqual([]);
  });

  it("saves nothing before any token is known", async () => {
    const { repository } = await setup({});

    expect(await repository.save({ paths: new Map(), pricesUsd: new Map(), time: FIRST_RUN })).toBe(0);
  });

  it("lists the largest holders of one token and no account without a balance", async () => {
    const { repository } = await setup({ alice: { uact: 5 }, bob: { uact: 70, uakt: 999 }, carol: { uact: 0 }, dave: { uact: 5 } });

    expect(await repository.listHolders("uact", 10)).toEqual([
      { address: "bob", amount: "70" },
      { address: "alice", amount: "5" },
      { address: "dave", amount: "5" }
    ]);
    expect(await repository.listHolders("uact", 1)).toEqual([{ address: "bob", amount: "70" }]);
    expect(await repository.listHolders("ibc/none", 10)).toEqual([]);
  });

  async function setup(balances: Record<string, Record<string, number>>) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [Tokens, AccountBalances, IndexerState, Accounts]) await db.delete(table);

    for (const [address, amounts] of Object.entries(balances)) {
      const [{ id }] = await db.insert(Accounts).values({ address }).returning();
      await db.insert(AccountBalances).values(Object.entries(amounts).map(([denom, amount]) => ({ accountId: id, denom, amount: String(amount) })));
    }

    const repository = new TokensRepository(db);
    const read = async () => (await repository.list()).sort((a, b) => a.denom.localeCompare(b.denom));
    return { repository, db, read };
  }
});
