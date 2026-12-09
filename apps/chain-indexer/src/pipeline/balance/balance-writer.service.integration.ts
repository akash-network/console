import { eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { BulkInserter } from "@src/db/bulk-inserter.service";
import { AccountBalances, Accounts, BalanceChanges } from "@src/db/schema";
import type { ResolvedBalanceChange } from "@src/pipeline/balance/balance-writer.service";
import { BalanceWriter } from "@src/pipeline/balance/balance-writer.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe(BalanceWriter.name, () => {
  it("continues each account's running balance from its last ledger entry below the batch", async () => {
    const { writer, db, accountIds } = await setup({ accounts: 2 });
    const [first, second] = accountIds;
    await db.transaction(tx =>
      writer.write(tx, [
        change({ accountId: first, delta: 100n, height: 10, eventIndex: 0 }),
        change({ accountId: second, delta: 7n, height: 10, eventIndex: 1 }),
        change({ accountId: first, delta: -40n, height: 11, eventIndex: 0 }),
        change({ accountId: first, delta: 5n, height: 11, eventIndex: 1 })
      ])
    );

    await db.transaction(tx =>
      writer.write(tx, [change({ accountId: first, delta: 1n, height: 12, eventIndex: 0 }), change({ accountId: second, delta: 3n, height: 12, eventIndex: 1 })])
    );

    expect(await ledgerAt(db, 12)).toEqual([
      { accountId: first, balanceAfter: "66" },
      { accountId: second, balanceAfter: "10" }
    ]);
  });

  it("keeps the balances of one account's denoms apart", async () => {
    const { writer, db, accountIds } = await setup({ accounts: 1 });
    const [account] = accountIds;
    await db.transaction(tx =>
      writer.write(tx, [
        change({ accountId: account, denom: "uakt", delta: 100n, height: 10, eventIndex: 0 }),
        change({ accountId: account, denom: "uact", delta: 9n, height: 10, eventIndex: 1 })
      ])
    );

    await db.transaction(tx => writer.write(tx, [change({ accountId: account, denom: "uact", delta: 1n, height: 11, eventIndex: 0 })]));

    expect(await ledgerAt(db, 11)).toEqual([{ accountId: account, balanceAfter: "10" }]);
  });

  it("ignores ledger entries at or above the batch's first height when a block is committed again", async () => {
    const { writer, db, accountIds } = await setup({ accounts: 1 });
    const [account] = accountIds;
    const batch = [
      change({ accountId: account, delta: 100n, height: 10, eventIndex: 0 }),
      change({ accountId: account, delta: 20n, height: 11, eventIndex: 0 }),
      change({ accountId: account, delta: 3n, height: 12, eventIndex: 0 })
    ];
    await db.transaction(tx => writer.write(tx, batch));

    await db.transaction(tx => writer.write(tx, batch.slice(1)));

    expect(await ledgerAt(db, 12)).toEqual([{ accountId: account, balanceAfter: "123" }]);
    expect(await db.select({ amount: AccountBalances.amount }).from(AccountBalances).where(eq(AccountBalances.accountId, account))).toEqual([{ amount: "123" }]);
  });

  async function ledgerAt(db: ChainDatabase, height: number) {
    return await db
      .select({ accountId: BalanceChanges.accountId, balanceAfter: BalanceChanges.balanceAfter })
      .from(BalanceChanges)
      .where(eq(BalanceChanges.height, height))
      .orderBy(BalanceChanges.eventIndex);
  }

  function change(input: Partial<ResolvedBalanceChange>): ResolvedBalanceChange {
    return {
      accountId: 1,
      counterpartyAccountId: null,
      denom: "uakt",
      delta: 0n,
      reason: "transfer",
      height: 10,
      txIndex: 0,
      eventIndex: 0,
      ...input
    };
  }

  async function setup(input: { accounts: number }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(BalanceChanges);
    await db.delete(AccountBalances);
    const accounts = await db
      .insert(Accounts)
      .values(Array.from({ length: input.accounts }, () => ({ address: `akash1${crypto.randomUUID().replaceAll("-", "")}` })))
      .returning({ id: Accounts.id });

    return { writer: new BalanceWriter(new BulkInserter()), db, accountIds: accounts.map(account => account.id) };
  }
});
