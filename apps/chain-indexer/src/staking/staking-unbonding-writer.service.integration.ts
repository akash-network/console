import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, StakingUnbondings } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { StakingUnbondingBlockChanges } from "@src/staking/staking-unbonding-deriver";
import { StakingUnbondingWriter } from "@src/staking/staking-unbonding-writer.service";

const DELEGATOR = "akash1unbonder";
const VALIDATOR = "akashvaloper1validator";

describe(StakingUnbondingWriter.name, () => {
  it("stores each unbonding once however often its block is committed", async () => {
    const { write, readUnbondings, delegatorAccountId } = await setup();
    const completionTime = new Date("2026-12-04T14:50:09Z");
    const blocks: StakingUnbondingBlockChanges[] = [
      {
        height: 50,
        warnings: [],
        unbondings: [
          { ordinal: 0, txIndex: 2, type: "unbond", delegator: DELEGATOR, validator: VALIDATOR, amount: "70624617", completionTime, creationHeight: null },
          { ordinal: 1, txIndex: 2, type: "unbond", delegator: DELEGATOR, validator: VALIDATOR, amount: "5", completionTime, creationHeight: null }
        ]
      },
      {
        height: 60,
        warnings: [],
        unbondings: [
          { ordinal: 0, txIndex: 0, type: "cancel", delegator: DELEGATOR, validator: VALIDATOR, amount: "5000000", completionTime: null, creationHeight: 50 }
        ]
      }
    ];

    await write(blocks);
    await write(blocks.slice(0, 1));
    await write(blocks);

    const common = { delegatorAccountId, validatorOperatorAddress: VALIDATOR };
    expect(await readUnbondings()).toEqual([
      { ...common, height: 50, ordinal: 0, txIndex: 2, type: "unbond", amount: "70624617", completionTime, creationHeight: null },
      { ...common, height: 50, ordinal: 1, txIndex: 2, type: "unbond", amount: "5", completionTime, creationHeight: null },
      { ...common, height: 60, ordinal: 0, txIndex: 0, type: "cancel", amount: "5000000", completionTime: null, creationHeight: 50 }
    ]);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE cosmos.accounts CASCADE`);
    const [account] = await db.insert(Accounts).values({ address: DELEGATOR }).returning();
    const writer = container.resolve(StakingUnbondingWriter);
    const accountIds = new Map([[DELEGATOR, account.id]]);

    return {
      delegatorAccountId: account.id,
      write: (blocks: StakingUnbondingBlockChanges[]) => db.transaction(tx => writer.write(tx, blocks, accountIds)),
      readUnbondings: () => db.select().from(StakingUnbondings).orderBy(StakingUnbondings.height, StakingUnbondings.ordinal)
    };
  }
});
