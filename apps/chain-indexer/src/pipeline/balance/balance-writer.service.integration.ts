import { inArray } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { AccountBalances, Accounts, BalanceChanges } from "@src/db/schema";
import type { ResolvedBalanceChange } from "@src/pipeline/balance/balance-writer.service";
import { BalanceWriter } from "@src/pipeline/balance/balance-writer.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe(BalanceWriter.name, () => {
  it("continues each account's running balance from its last change before the batch", async () => {
    const { writer, db, alice, bob } = await setup();
    await db.transaction(tx =>
      writer.write(tx, [
        change({ accountId: alice, delta: 100n, height: 100, eventIndex: 0 }),
        change({ accountId: alice, delta: -40n, height: 100, eventIndex: 1 }),
        change({ accountId: bob, delta: 900n, height: 100, eventIndex: 2 })
      ])
    );

    await db.transaction(tx =>
      writer.write(tx, [
        change({ accountId: alice, delta: 1n, height: 102, eventIndex: 0 }),
        change({ accountId: bob, delta: -100n, height: 102, eventIndex: 1 })
      ])
    );

    expect(await balancesAfter(db, 102)).toEqual([
      { accountId: alice, denom: "uakt", balanceAfter: "61" },
      { accountId: bob, denom: "uakt", balanceAfter: "800" }
    ]);
  });

  it("keeps the balances of an account's denoms apart", async () => {
    const { writer, db, alice } = await setup();
    await db.transaction(tx =>
      writer.write(tx, [
        change({ accountId: alice, denom: "uakt", delta: 100n, height: 200, eventIndex: 0 }),
        change({ accountId: alice, denom: "uact", delta: 7n, height: 200, eventIndex: 1 })
      ])
    );

    await db.transaction(tx =>
      writer.write(tx, [
        change({ accountId: alice, denom: "uact", delta: 1n, height: 201, eventIndex: 0 }),
        change({ accountId: alice, denom: "uakt", delta: 1n, height: 201, eventIndex: 1 })
      ])
    );

    expect(await balancesAfter(db, 201)).toEqual([
      { accountId: alice, denom: "uact", balanceAfter: "8" },
      { accountId: alice, denom: "uakt", balanceAfter: "101" }
    ]);
  });

  it("ignores later changes when a batch is written behind the frontier", async () => {
    const { writer, db, alice } = await setup();
    await db.transaction(tx => writer.write(tx, [change({ accountId: alice, delta: 100n, height: 300, eventIndex: 0 })]));
    await db.transaction(tx => writer.write(tx, [change({ accountId: alice, delta: 50n, height: 310, eventIndex: 0 })]));

    await db.transaction(tx => writer.write(tx, [change({ accountId: alice, delta: -30n, height: 305, eventIndex: 0 })]));

    expect(await balancesAfter(db, 305)).toEqual([{ accountId: alice, denom: "uakt", balanceAfter: "70" }]);
  });

  it("starts an account without earlier changes from zero and folds the batch into its current balance", async () => {
    const { writer, db, alice, bob } = await setup();
    await db.transaction(tx => writer.write(tx, [change({ accountId: bob, delta: 900n, height: 400, eventIndex: 0 })]));

    await db.transaction(tx =>
      writer.write(tx, [
        change({ accountId: alice, delta: 25n, height: 401, eventIndex: 0 }),
        change({ accountId: alice, delta: -5n, height: 401, eventIndex: 1 })
      ])
    );

    expect(await balancesAfter(db, 401)).toEqual([
      { accountId: alice, denom: "uakt", balanceAfter: "25" },
      { accountId: alice, denom: "uakt", balanceAfter: "20" }
    ]);
    expect(
      await db
        .select()
        .from(AccountBalances)
        .where(inArray(AccountBalances.accountId, [alice, bob]))
        .orderBy(AccountBalances.accountId)
    ).toEqual([
      { accountId: alice, denom: "uakt", amount: "20" },
      { accountId: bob, denom: "uakt", amount: "900" }
    ]);
  });

  function change(input: Partial<ResolvedBalanceChange> & Pick<ResolvedBalanceChange, "accountId" | "delta" | "height" | "eventIndex">): ResolvedBalanceChange {
    return { counterpartyAccountId: null, denom: "uakt", reason: "transfer", txIndex: 0, ...input };
  }

  async function balancesAfter(db: ChainDatabase, height: number) {
    const rows = await db.select().from(BalanceChanges).orderBy(BalanceChanges.height, BalanceChanges.eventIndex);
    return rows.filter(row => row.height === height).map(row => ({ accountId: row.accountId, denom: row.denom, balanceAfter: row.balanceAfter }));
  }

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    const writer = container.resolve(BalanceWriter);
    const [alice, bob] = await db
      .insert(Accounts)
      .values([{ address: `akash1alice${randomUUID()}` }, { address: `akash1bob${randomUUID()}` }])
      .returning();
    return { writer, db, alice: alice.id, bob: bob.id };
  }
});
