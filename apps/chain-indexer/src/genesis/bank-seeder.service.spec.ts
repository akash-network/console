import { describe, expect, it } from "vitest";

import { AccountBalances, BalanceChanges } from "@src/db/schema";
import { BankSeeder } from "@src/genesis/bank-seeder.service";
import { UNTRACKED_ACCOUNT_ADDRESSES } from "@src/pipeline/balance/module-address-registry";

import { buildTxFake, rowsFor } from "@test/fakes/build-tx-fake";
import { BONDED_POOL_ADDRESS, buildParsedGenesis, VALIDATOR_ACCOUNT_ADDRESS } from "@test/fakes/genesis-fixtures";

describe(BankSeeder.name, () => {
  it("writes a current balance and a genesis ledger entry for each coin", async () => {
    const { seeder, tx, inserts } = setup();

    await seeder.seed(tx, buildParsedGenesis(), context());

    expect(rowsFor(inserts, AccountBalances)).toEqual([
      { accountId: 1, denom: "uakt", amount: "10" },
      { accountId: 2, denom: "uakt", amount: "5" },
      { accountId: 3, denom: "uakt", amount: "20" },
      { accountId: 4, denom: "uakt", amount: "40" },
      { accountId: 5, denom: "uakt", amount: "1000000" }
    ]);
    expect(rowsFor(inserts, BalanceChanges)).toEqual([
      { accountId: 1, denom: "uakt", delta: "10", balanceAfter: "10", reason: "genesis", height: 0, txIndex: null, eventIndex: 0, counterpartyAccountId: null },
      { accountId: 2, denom: "uakt", delta: "5", balanceAfter: "5", reason: "genesis", height: 0, txIndex: null, eventIndex: 1, counterpartyAccountId: null },
      { accountId: 3, denom: "uakt", delta: "20", balanceAfter: "20", reason: "genesis", height: 0, txIndex: null, eventIndex: 2, counterpartyAccountId: null },
      { accountId: 4, denom: "uakt", delta: "40", balanceAfter: "40", reason: "genesis", height: 0, txIndex: null, eventIndex: 3, counterpartyAccountId: null },
      {
        accountId: 5,
        denom: "uakt",
        delta: "1000000",
        balanceAfter: "1000000",
        reason: "genesis",
        height: 0,
        txIndex: null,
        eventIndex: 4,
        counterpartyAccountId: null
      }
    ]);
  });

  it("seeds current balances that total the genesis supply", async () => {
    const { seeder, tx, inserts } = setup();
    const genesis = buildParsedGenesis();

    await seeder.seed(tx, genesis, context());

    const seededTotal = rowsFor(inserts, AccountBalances).reduce((sum, row) => sum + BigInt(row.amount as string), 0n);
    const supplyTotal = genesis.supply.reduce((sum, coin) => sum + BigInt(coin.amount), 0n);
    expect(seededTotal).toBe(supplyTotal);
  });

  it("leaves out the untracked system accounts' genesis balances", async () => {
    const { seeder, tx, inserts } = setup();
    const [untrackedAddress] = [...UNTRACKED_ACCOUNT_ADDRESSES];
    const genesis = {
      ...buildParsedGenesis(),
      balances: [
        { address: "akash1base", coins: [{ denom: "uakt", amount: "10" }] },
        { address: untrackedAddress, coins: [{ denom: "uakt", amount: "7" }] }
      ]
    };

    await seeder.seed(tx, genesis, context());

    expect(rowsFor(inserts, AccountBalances)).toEqual([{ accountId: 1, denom: "uakt", amount: "10" }]);
    expect(rowsFor(inserts, BalanceChanges)).toHaveLength(1);
  });

  it("throws when a balance address was not interned", async () => {
    const { seeder, tx } = setup();
    const genesis = { ...buildParsedGenesis(), balances: [{ address: "akash1missing", coins: [{ denom: "uakt", amount: "1" }] }] };

    await expect(seeder.seed(tx, genesis, context())).rejects.toThrow("No interned account id for balance address akash1missing");
  });

  function context() {
    return {
      accountIdByAddress: new Map([
        ["akash1base", 1],
        ["akash1module", 2],
        ["akash1vesting", 3],
        [VALIDATOR_ACCOUNT_ADDRESS, 4],
        [BONDED_POOL_ADDRESS, 5]
      ]),
      initialHeight: 1
    };
  }

  function setup() {
    const { tx, inserts } = buildTxFake();
    return { seeder: new BankSeeder(), tx, inserts };
  }
});
