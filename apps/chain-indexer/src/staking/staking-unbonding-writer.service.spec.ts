import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { StakingUnbondings } from "@src/db/schema";
import type { ChainTransaction } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { StakingUnbonding, StakingUnbondingBlockChanges } from "@src/staking/staking-unbonding-deriver";
import { StakingUnbondingWriter } from "@src/staking/staking-unbonding-writer.service";

const DELEGATOR = "akash1delegator";
const VALIDATOR = "akashvaloper1validator";
const ACCOUNT_IDS = new Map([[DELEGATOR, 12]]);

describe(StakingUnbondingWriter.name, () => {
  it("names its log context", () => {
    const { logger } = setup();

    expect(logger.setContext).toHaveBeenCalledWith("STAKING_UNBONDING_WRITER");
  });

  it("writes nothing and logs nothing for blocks without unbonding events", async () => {
    const { writer, tx, inserts, logger } = setup();

    await writer.write(tx, [{ height: 10, unbondings: [], warnings: [] }], ACCOUNT_IDS);

    expect(inserts).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("appends every unbonding of the batch under its block, with the delegator's account, ignoring conflicts", async () => {
    const { writer, tx, inserts } = setup();
    const completionTime = new Date("2026-12-04T14:50:09Z");

    await writer.write(
      tx,
      [
        blockChanges(10, [unbonding({ ordinal: 0, txIndex: 3, amount: "70", completionTime }), unbonding({ ordinal: 1, txIndex: 4, amount: "9", completionTime })]),
        blockChanges(11, [unbonding({ ordinal: 0, txIndex: 0, type: "cancel", amount: "5", completionTime: null, creationHeight: 10 })])
      ],
      ACCOUNT_IDS
    );

    expect(inserts).toEqual([
      {
        table: StakingUnbondings,
        conflict: "doNothing",
        rows: [
          row({ height: 10, ordinal: 0, txIndex: 3, amount: "70", completionTime }),
          row({ height: 10, ordinal: 1, txIndex: 4, amount: "9", completionTime }),
          row({ height: 11, ordinal: 0, txIndex: 0, type: "cancel", amount: "5", completionTime: null, creationHeight: 10 })
        ]
      }
    ]);
  });

  it("refuses an unbonding whose delegator was not interned", async () => {
    const { writer, tx } = setup();

    await expect(writer.write(tx, [blockChanges(10, [unbonding({})])], new Map())).rejects.toThrow("No interned account id for address akash1delegator");
  });

  it("logs the batch's malformed events once, with their count and the first of them", async () => {
    const { writer, tx, logger } = setup();

    await writer.write(
      tx,
      [
        { height: 10, unbondings: [], warnings: ["first", "second"] },
        { height: 11, unbondings: [], warnings: ["third"] }
      ],
      ACCOUNT_IDS
    );

    expect(logger.warn.mock.calls).toEqual([[{ event: "STAKING_UNBONDING_EVENTS_MALFORMED", count: 3, first: "first" }]]);
  });

  function unbonding(overrides: Partial<StakingUnbonding>): StakingUnbonding {
    return {
      ordinal: 0,
      txIndex: 0,
      type: "unbond",
      delegator: DELEGATOR,
      validator: VALIDATOR,
      amount: "1",
      completionTime: new Date("2026-12-01T00:00:00Z"),
      creationHeight: null,
      ...overrides
    };
  }

  function row(overrides: Partial<typeof StakingUnbondings.$inferInsert>) {
    return {
      height: 10,
      ordinal: 0,
      txIndex: 0,
      type: "unbond",
      delegatorAccountId: 12,
      validatorOperatorAddress: VALIDATOR,
      amount: "1",
      completionTime: null,
      creationHeight: null,
      ...overrides
    };
  }

  function blockChanges(height: number, unbondings: StakingUnbonding[]): StakingUnbondingBlockChanges {
    return { height, unbondings, warnings: [] };
  }

  function setup() {
    const inserts: Array<{ table: unknown; rows: Record<string, unknown>[]; conflict: string }> = [];
    const tx = {
      insert: (table: unknown) => ({
        values: (rows: Record<string, unknown>[]) => ({
          onConflictDoNothing: async () => {
            inserts.push({ table, rows, conflict: "doNothing" });
          }
        })
      })
    };
    const logger = mock<LoggerService>();

    return { writer: new StakingUnbondingWriter(logger), tx: tx as unknown as ChainTransaction, inserts, logger };
  }
});
