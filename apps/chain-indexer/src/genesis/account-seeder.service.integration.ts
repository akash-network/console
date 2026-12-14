import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts } from "@src/db/schema";
import { AccountSeeder } from "@src/genesis/account-seeder.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

import { BONDED_POOL_ADDRESS, buildParsedGenesis,VALIDATOR_ACCOUNT_ADDRESS } from "@test/fakes/genesis-fixtures";

describe(AccountSeeder.name, () => {
  it("returns the ids of accounts that already exist alongside the ones it inserts", async () => {
    const { seeder, db, existing } = await setup();

    const idByAddress = await db.transaction(tx => seeder.intern(tx, buildParsedGenesis()));

    expect(idByAddress.get("akash1base")).toBe(existing.id);
    expect([...idByAddress.keys()].sort()).toEqual(["akash1base", "akash1module", "akash1vesting", VALIDATOR_ACCOUNT_ADDRESS, BONDED_POOL_ADDRESS].sort());
    expect(new Set(idByAddress.values()).size).toBe(5);
  });

  it("interns plain addresses once each and returns the ids of the ones that already exist", async () => {
    const { seeder, db, existing } = await setup();

    const idByAddress = await db.transaction(tx => seeder.internAddresses(tx, ["akash1new", "akash1base", "akash1new"]));

    expect(idByAddress.get("akash1base")).toBe(existing.id);
    expect([...idByAddress.keys()].sort()).toEqual(["akash1base", "akash1new"]);
    expect(await db.select({ address: Accounts.address, isModuleAccount: Accounts.isModuleAccount }).from(Accounts).orderBy(Accounts.address)).toEqual([
      { address: "akash1base", isModuleAccount: false },
      { address: "akash1new", isModuleAccount: false }
    ]);
  });

  it("interns no account for an empty address list", async () => {
    const { seeder, db } = await setup();

    const idByAddress = await db.transaction(tx => seeder.internAddresses(tx, []));

    expect(idByAddress.size).toBe(0);
    expect(await db.select().from(Accounts)).toHaveLength(1);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Accounts);
    const [existing] = await db.insert(Accounts).values({ address: "akash1base" }).returning();
    return { seeder: new AccountSeeder(), db, existing };
  }
});
