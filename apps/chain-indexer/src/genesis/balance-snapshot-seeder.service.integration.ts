import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { AccountBalances, Accounts, BalanceChanges } from "@src/db/schema";
import { AccountSeeder } from "@src/genesis/account-seeder.service";
import type { BalanceSnapshot } from "@src/genesis/balance-snapshot";
import { BalanceSnapshotSeeder } from "@src/genesis/balance-snapshot-seeder.service";
import { BankSeeder } from "@src/genesis/bank-seeder.service";
import type { ParsedGenesis } from "@src/genesis/genesis-schema";
import { BalanceWriter } from "@src/pipeline/balance/balance-writer.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

import { buildParsedGenesis } from "@test/fakes/genesis-fixtures";

const SNAPSHOT_HEIGHT = 5000;

describe(BalanceSnapshotSeeder.name, () => {
  it("moves every holding from its genesis balance to the chain's in one ledger entry at the snapshot height", async () => {
    const { db, seedGenesisThenSnapshot } = await setup();

    await seedGenesisThenSnapshot({
      genesisBalances: [
        { address: "akash1alice", coins: [{ denom: "uakt", amount: "100" }] },
        { address: "akash1bob", coins: [{ denom: "uakt", amount: "40" }] },
        { address: "akash1dave", coins: [{ denom: "uakt", amount: "8" }] }
      ],
      chainBalances: [
        {
          address: "akash1alice",
          coins: [
            { denom: "uakt", amount: "130" },
            { denom: "ibc/ATOM", amount: "7" }
          ]
        },
        { address: "akash1carol", coins: [{ denom: "uakt", amount: "9" }] },
        { address: "akash1dave", coins: [{ denom: "uakt", amount: "8" }] }
      ]
    });

    expect(await ledgerAt(db, SNAPSHOT_HEIGHT)).toEqual([
      { address: "akash1alice", denom: "ibc/ATOM", delta: "7", balanceAfter: "7", reason: "unrecorded_history", eventIndex: 0 },
      { address: "akash1alice", denom: "uakt", delta: "30", balanceAfter: "130", reason: "unrecorded_history", eventIndex: 1 },
      { address: "akash1bob", denom: "uakt", delta: "-40", balanceAfter: "0", reason: "unrecorded_history", eventIndex: 2 },
      { address: "akash1carol", denom: "uakt", delta: "9", balanceAfter: "9", reason: "unrecorded_history", eventIndex: 3 }
    ]);
    expect(await currentBalances(db)).toEqual([
      { address: "akash1alice", denom: "ibc/ATOM", amount: "7" },
      { address: "akash1alice", denom: "uakt", amount: "130" },
      { address: "akash1bob", denom: "uakt", amount: "0" },
      { address: "akash1carol", denom: "uakt", amount: "9" },
      { address: "akash1dave", denom: "uakt", amount: "8" }
    ]);
  });

  it("gives the first change after the snapshot height the chain's balance to continue from", async () => {
    const { db, writer, seedGenesisThenSnapshot } = await setup();
    await seedGenesisThenSnapshot({
      genesisBalances: [{ address: "akash1alice", coins: [{ denom: "uakt", amount: "100" }] }],
      chainBalances: [{ address: "akash1alice", coins: [{ denom: "uakt", amount: "130" }] }]
    });
    const [alice] = await db.select().from(Accounts);

    await db.transaction(tx =>
      writer.write(tx, [
        {
          accountId: alice.id,
          counterpartyAccountId: null,
          denom: "uakt",
          delta: -30n,
          reason: "transfer",
          height: SNAPSHOT_HEIGHT + 1,
          txIndex: 0,
          eventIndex: 0
        }
      ])
    );

    expect(await ledgerAt(db, SNAPSHOT_HEIGHT + 1)).toEqual([
      { address: "akash1alice", denom: "uakt", delta: "-30", balanceAfter: "100", reason: "transfer", eventIndex: 0 }
    ]);
    expect(await currentBalances(db)).toEqual([{ address: "akash1alice", denom: "uakt", amount: "100" }]);
  });

  async function ledgerAt(db: ChainDatabase, height: number) {
    const rows = await db.select().from(BalanceChanges).orderBy(BalanceChanges.eventIndex);
    const addressById = await addressesById(db);
    return rows
      .filter(row => row.height === height)
      .map(row => ({
        address: addressById.get(row.accountId),
        denom: row.denom,
        delta: row.delta,
        balanceAfter: row.balanceAfter,
        reason: row.reason,
        eventIndex: row.eventIndex
      }));
  }

  async function currentBalances(db: ChainDatabase) {
    const rows = await db.select().from(AccountBalances);
    const addressById = await addressesById(db);
    return rows
      .map(row => ({ address: addressById.get(row.accountId), denom: row.denom, amount: row.amount }))
      .sort((a, b) => `${a.address}/${a.denom}`.localeCompare(`${b.address}/${b.denom}`));
  }

  async function addressesById(db: ChainDatabase) {
    return new Map((await db.select().from(Accounts)).map(account => [account.id, account.address]));
  }

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(BalanceChanges);
    await db.delete(AccountBalances);
    await db.delete(Accounts);
    const accountSeeder = container.resolve(AccountSeeder);
    const bankSeeder = container.resolve(BankSeeder);
    const seeder = container.resolve(BalanceSnapshotSeeder);

    const seedGenesisThenSnapshot = async (input: { genesisBalances: ParsedGenesis["balances"]; chainBalances: BalanceSnapshot["balances"] }) => {
      const genesis: ParsedGenesis = { ...buildParsedGenesis(), accounts: [], delegations: [], balances: input.genesisBalances };
      const snapshot: BalanceSnapshot = { chainId: genesis.chainId, height: SNAPSHOT_HEIGHT, balances: input.chainBalances };
      await db.transaction(async tx => {
        const accountIdByAddress = await accountSeeder.intern(tx, genesis);
        await bankSeeder.seed(tx, genesis, { accountIdByAddress, initialHeight: genesis.initialHeight });
        await seeder.seed(tx, genesis, snapshot);
      });
    };

    return { db, writer: container.resolve(BalanceWriter), seedGenesisThenSnapshot };
  }
});
