import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { AccountBalances, Accounts, Delegations, UnbondingDelegations, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { AddressHoldingsService } from "@src/services/address-holdings/address-holdings.service";

const ALICE = "akash1alice000000000000000000000000000000000";
const BOB = "akash1bob00000000000000000000000000000000000";
const NOBODY = "akash1nobody0000000000000000000000000000000";

describe(AddressHoldingsService.name, () => {
  describe("listBalances", () => {
    it("lists the address's non-zero balances by denom, exact to the last unit", async () => {
      const { service } = await setup();

      expect(await service.listBalances(ALICE)).toEqual([
        { denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1", amount: "5" },
        { denom: "uakt", amount: "123456789012345678901234567890" }
      ]);
    });

    it("lists nothing for an address the chain never touched", async () => {
      const { service } = await setup();

      expect(await service.listBalances(NOBODY)).toEqual([]);
    });
  });

  describe("listDelegations", () => {
    it("values each delegation at its validator's exchange rate, rounded down, largest first", async () => {
      const { service } = await setup();

      expect(await service.listDelegations(ALICE)).toEqual([
        {
          validator: { operatorAddress: "akashvaloper1beta", moniker: "Beta", status: "unbonding", jailed: true },
          shares: "1000.000000000000000000",
          amount: "1000"
        },
        {
          validator: { operatorAddress: "akashvaloper1alpha", moniker: "Alpha", status: "bonded", jailed: false },
          shares: "100.000000000000000000",
          amount: "66"
        },
        {
          validator: { operatorAddress: "akashvaloper1gamma", moniker: null, status: null, jailed: false },
          shares: "7.000000000000000000",
          amount: null
        },
        {
          validator: { operatorAddress: "akashvaloper1gone", moniker: null, status: null, jailed: null },
          shares: "3.000000000000000000",
          amount: null
        }
      ]);
    });

    it("lists nothing for an address that delegates nothing", async () => {
      const { service } = await setup();

      expect(await service.listDelegations(BOB)).toEqual([]);
      expect(await service.listDelegations(NOBODY)).toEqual([]);
    });
  });

  describe("listUnbondings", () => {
    it("lists the address's unbonding entries soonest release first", async () => {
      const { service } = await setup();

      expect(await service.listUnbondings(ALICE)).toEqual([
        {
          validator: { operatorAddress: "akashvaloper1beta", moniker: "Beta", status: "unbonding", jailed: true },
          creationHeight: 90,
          completionTime: "2026-12-20T00:00:00.000Z",
          initialBalance: "500",
          balance: "450"
        },
        {
          validator: { operatorAddress: "akashvaloper1alpha", moniker: "Alpha", status: "bonded", jailed: false },
          creationHeight: 100,
          completionTime: "2026-12-30T00:00:00.000Z",
          initialBalance: "20",
          balance: "20"
        },
        {
          validator: { operatorAddress: "akashvaloper1alpha", moniker: "Alpha", status: "bonded", jailed: false },
          creationHeight: 101,
          completionTime: "2026-12-30T00:00:00.000Z",
          initialBalance: "30",
          balance: "30"
        }
      ]);
    });

    it("lists nothing for an address that unbonds nothing", async () => {
      const { service } = await setup();

      expect(await service.listUnbondings(BOB)).toEqual([]);
      expect(await service.listUnbondings(NOBODY)).toEqual([]);
    });
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(UnbondingDelegations);
    await db.delete(Delegations);
    await db.delete(Validators);
    await db.delete(AccountBalances);
    await db.delete(Accounts);

    const [alice, bob] = await db
      .insert(Accounts)
      .values([{ address: ALICE }, { address: BOB }])
      .returning();
    await db.insert(AccountBalances).values([
      { accountId: alice.id, denom: "uakt", amount: "123456789012345678901234567890" },
      { accountId: alice.id, denom: "uact", amount: "0" },
      { accountId: alice.id, denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1", amount: "5" },
      { accountId: bob.id, denom: "uakt", amount: "9" }
    ]);
    await db
      .insert(Validators)
      .values([
        { operatorAddress: "akashvaloper1alpha", moniker: "Alpha", status: "bonded", tokens: "200", delegatorShares: "300" },
        { operatorAddress: "akashvaloper1beta", moniker: "Beta", status: "unbonding", jailed: true, tokens: "1000", delegatorShares: "1000" },
        { operatorAddress: "akashvaloper1gamma" }
      ]);
    await db.insert(Delegations).values([
      { delegatorAccountId: alice.id, validatorOperatorAddress: "akashvaloper1alpha", shares: "100" },
      { delegatorAccountId: alice.id, validatorOperatorAddress: "akashvaloper1beta", shares: "1000" },
      { delegatorAccountId: alice.id, validatorOperatorAddress: "akashvaloper1gamma", shares: "7" },
      { delegatorAccountId: alice.id, validatorOperatorAddress: "akashvaloper1gone", shares: "3" }
    ]);
    await db.insert(UnbondingDelegations).values([
      {
        delegatorAccountId: alice.id,
        validatorOperatorAddress: "akashvaloper1alpha",
        creationHeight: 101,
        completionTime: new Date("2026-12-30T00:00:00Z"),
        initialBalance: "30",
        balance: "30"
      },
      {
        delegatorAccountId: alice.id,
        validatorOperatorAddress: "akashvaloper1alpha",
        creationHeight: 100,
        completionTime: new Date("2026-12-30T00:00:00Z"),
        initialBalance: "20",
        balance: "20"
      },
      {
        delegatorAccountId: alice.id,
        validatorOperatorAddress: "akashvaloper1beta",
        creationHeight: 90,
        completionTime: new Date("2026-12-20T00:00:00Z"),
        initialBalance: "500",
        balance: "450"
      }
    ]);

    return { service: container.resolve(AddressHoldingsService) };
  }
});
