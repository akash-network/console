import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, StakeChanges } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { StakeChangeBlockChanges } from "@src/staking/stake-change-deriver";
import { StakeChangeWriter } from "@src/staking/stake-change-writer.service";

describe(StakeChangeWriter.name, () => {
  it("stores each movement once however often its block is committed", async () => {
    const { write, readChanges, idOf } = await setup();
    const blocks: StakeChangeBlockChanges[] = [
      {
        height: 50,
        changes: [
          { ordinal: 0, txIndex: 2, type: "redelegate_out", delegator: "akash1delegator", validator: "akash1from", otherValidator: "akash1to", amount: "7" },
          { ordinal: 1, txIndex: 2, type: "redelegate_in", delegator: "akash1delegator", validator: "akash1to", otherValidator: "akash1from", amount: "7" }
        ]
      },
      {
        height: 60,
        changes: [{ ordinal: 0, txIndex: 0, type: "delegate", delegator: "akash1delegator", validator: "akash1from", otherValidator: null, amount: "90" }]
      }
    ];

    await write(blocks);
    await write(blocks.slice(0, 1));

    const [delegatorAccountId, from, to] = ["akash1delegator", "akash1from", "akash1to"].map(idOf);
    expect(await readChanges()).toEqual([
      { height: 50, ordinal: 0, txIndex: 2, type: "redelegate_out", delegatorAccountId, validatorAccountId: from, otherValidatorAccountId: to, amount: "7" },
      { height: 50, ordinal: 1, txIndex: 2, type: "redelegate_in", delegatorAccountId, validatorAccountId: to, otherValidatorAccountId: from, amount: "7" },
      { height: 60, ordinal: 0, txIndex: 0, type: "delegate", delegatorAccountId, validatorAccountId: from, otherValidatorAccountId: null, amount: "90" }
    ]);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE cosmos.accounts CASCADE`);
    const accounts = await db
      .insert(Accounts)
      .values(["akash1delegator", "akash1from", "akash1to"].map(address => ({ address })))
      .returning();
    const accountIds = new Map(accounts.map(({ address, id }) => [address, id]));
    const writer = container.resolve(StakeChangeWriter);

    return {
      idOf: (address: string) => accountIds.get(address),
      write: (blocks: StakeChangeBlockChanges[]) => db.transaction(tx => writer.write(tx, blocks, accountIds)),
      readChanges: () => db.select().from(StakeChanges).orderBy(StakeChanges.height, StakeChanges.ordinal)
    };
  }
});
