import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DecodedBlock, DecodedEvent, DecodedTransaction } from "@src/pipeline/decoded-block";
import type { StakingUnbondingBlockChanges } from "@src/staking/staking-unbonding-deriver";
import { collectStakingUnbondingAddresses, deriveStakingUnbondings, STAKING_UNBONDING_EVENT_TYPES } from "@src/staking/staking-unbonding-deriver";

const DELEGATOR = "akash1353ewfc0v7pnn3xre6v9lraghxrhenswly2yfs";
const VALIDATOR = "akashvaloper17rzdt88vawuuq797jffk0dc9daw4vkgpumh60w";
const HEIGHT = 700;

describe(deriveStakingUnbondings.name, () => {
  it("reads an unbond with its delegator, validator, amount and completion time", () => {
    expect(deriveStakingUnbondings(buildBlock([{ events: [unbondEvent()] }]))).toEqual({
      height: HEIGHT,
      unbondings: [
        {
          ordinal: 0,
          txIndex: 0,
          type: "unbond",
          delegator: DELEGATOR,
          validator: VALIDATOR,
          amount: "70624617",
          completionTime: new Date("2026-12-04T14:50:09Z"),
          creationHeight: null
        }
      ],
      warnings: []
    });
  });

  it("reads a cancellation with the creation height of the entry it cancels", () => {
    expect(deriveStakingUnbondings(buildBlock([{ events: [cancelEvent()] }])).unbondings).toEqual([
      {
        ordinal: 0,
        txIndex: 0,
        type: "cancel",
        delegator: DELEGATOR,
        validator: VALIDATOR,
        amount: "5000000",
        completionTime: null,
        creationHeight: 29500504
      }
    ]);
  });

  it("numbers the unbonding events across the block's transactions in order and ignores other events", () => {
    const block = buildBlock([
      { events: [unbondEvent(), { type: "transfer", attributes: { amount: "1uakt" } }, cancelEvent()] },
      { events: [{ type: "transfer", attributes: { amount: "1uakt" } }] },
      { events: [unbondEvent()] }
    ]);

    expect(deriveStakingUnbondings(block).unbondings.map(unbonding => [unbonding.type, unbonding.txIndex, unbonding.ordinal])).toEqual([
      ["unbond", 0, 0],
      ["cancel", 0, 1],
      ["unbond", 2, 2]
    ]);
  });

  it("skips the events of a failed transaction", () => {
    const block = buildBlock([{ code: 11, events: [unbondEvent()] }, { events: [cancelEvent()] }]);

    expect(deriveStakingUnbondings(block).unbondings.map(unbonding => [unbonding.type, unbonding.txIndex, unbonding.ordinal])).toEqual([["cancel", 1, 0]]);
  });

  it("ignores block-level unbonding events", () => {
    const block = mock<DecodedBlock>({ height: HEIGHT, transactions: [], blockEvents: [unbondEvent()] });

    expect(deriveStakingUnbondings(block)).toEqual({ height: HEIGHT, unbondings: [], warnings: [] });
  });

  it.each([
    ["no delegator", { delegator: "" }],
    ["no validator", { validator: "" }],
    ["no amount", { amount: "" }],
    ["an amount in another denom", { amount: "100uact" }],
    ["an amount without a denom", { amount: "100" }],
    ["an amount with a fraction", { amount: "1.5uakt" }],
    ["an amount followed by another coin", { amount: "5uakt,7uact" }],
    ["an amount longer than the column", { amount: `${"9".repeat(39)}uakt` }],
    ["no completion time", { completion_time: "" }],
    ["an unparsable completion time", { completion_time: "soon" }]
  ])("warns about an unbond with %s and keeps numbering past it", (_reason, overrides) => {
    const changes = deriveStakingUnbondings(buildBlock([{ events: [unbondEvent(overrides), cancelEvent()] }]));

    expect(changes.unbondings.map(unbonding => [unbonding.type, unbonding.ordinal])).toEqual([["cancel", 1]]);
    expect(changes.warnings).toEqual([`height=${HEIGHT} ordinal=0 type=unbond: malformed unbonding event`]);
  });

  it("accepts an amount as long as the column", () => {
    const amount = "9".repeat(38);

    expect(deriveStakingUnbondings(buildBlock([{ events: [unbondEvent({ amount: `${amount}uakt` })] }])).unbondings[0].amount).toBe(amount);
  });

  it.each([
    ["no creation height", { creation_height: "" }],
    ["a creation height that is not a number", { creation_height: "latest" }],
    ["a negative creation height", { creation_height: "-5" }],
    ["a creation height beyond the safe integers", { creation_height: "9007199254740993" }],
    ["no delegator", { delegator: "" }]
  ])("warns about a cancellation with %s", (_reason, overrides) => {
    const changes = deriveStakingUnbondings(buildBlock([{ events: [cancelEvent(overrides)] }]));

    expect(changes.unbondings).toEqual([]);
    expect(changes.warnings).toEqual([`height=${HEIGHT} ordinal=0 type=cancel_unbonding_delegation: malformed unbonding event`]);
  });

  it("reads an unbond without a creation height and a cancellation without a completion time", () => {
    const block = buildBlock([{ events: [unbondEvent({ creation_height: "5" }), cancelEvent({ completion_time: "2026-12-04T14:50:09Z" })] }]);

    expect(deriveStakingUnbondings(block).unbondings.map(unbonding => [unbonding.creationHeight, unbonding.completionTime])).toEqual([
      [null, new Date("2026-12-04T14:50:09Z")],
      [29500504, null]
    ]);
  });

  it("lists the staking event types it reads for the decoder", () => {
    expect(STAKING_UNBONDING_EVENT_TYPES).toEqual(["unbond", "cancel_unbonding_delegation"]);
  });

  function unbondEvent(overrides: Record<string, string> = {}): DecodedEvent {
    return {
      type: "unbond",
      attributes: { validator: VALIDATOR, delegator: DELEGATOR, amount: "70624617uakt", completion_time: "2026-12-04T14:50:09Z", msg_index: "0", ...overrides }
    };
  }

  function cancelEvent(overrides: Record<string, string> = {}): DecodedEvent {
    return {
      type: "cancel_unbonding_delegation",
      attributes: { validator: VALIDATOR, delegator: DELEGATOR, amount: "5000000uakt", creation_height: "29500504", msg_index: "0", ...overrides }
    };
  }

  function buildBlock(txs: Array<{ code?: number; events: DecodedEvent[] }>): DecodedBlock {
    return mock<DecodedBlock>({
      height: HEIGHT,
      transactions: txs.map((tx, index) => mock<DecodedTransaction>({ index, code: tx.code ?? 0, events: tx.events })),
      blockEvents: []
    });
  }
});

describe(collectStakingUnbondingAddresses.name, () => {
  it("collects every delegator once", () => {
    const unbonding = { ordinal: 0, txIndex: 0, type: "unbond" as const, validator: VALIDATOR, amount: "1", completionTime: new Date(), creationHeight: null };
    const blocks: StakingUnbondingBlockChanges[] = [
      { height: 1, warnings: [], unbondings: [{ ...unbonding, delegator: "akash1first" }] },
      {
        height: 2,
        warnings: [],
        unbondings: [
          { ...unbonding, delegator: "akash1second" },
          { ...unbonding, ordinal: 1, delegator: "akash1first" }
        ]
      }
    ];

    expect(collectStakingUnbondingAddresses(blocks)).toEqual(new Set(["akash1first", "akash1second"]));
  });
});
