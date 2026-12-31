import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DecodedBlock, DecodedMessage, DecodedTransaction } from "@src/pipeline/decoded-block";
import { MSG_EXEC_TYPE_URL } from "@src/pipeline/msg-exec";
import { collectStakeChangeAddresses, deriveStakeChanges } from "@src/staking/stake-change-deriver";

const DELEGATOR = "akash1353ewfc0v7pnn3xre6v9lraghxrhenswly2yfs";
const OPERATOR = "akashvaloper1dq9wvqemmpvanmwsdttajsn4hmtx5zk7cgw7cz";
const OPERATOR_ACCOUNT = "akash1dq9wvqemmpvanmwsdttajsn4hmtx5zk7j2qcgg";
const OTHER_OPERATOR = "akashvaloper1qvsus5qg8yhre7k2c78xkkw4nvqqgev7zw5wzs";
const OTHER_OPERATOR_ACCOUNT = "akash1qvsus5qg8yhre7k2c78xkkw4nvqqgev7gv6gj6";
const HEIGHT = 700;

describe(deriveStakeChanges.name, () => {
  it.each([
    ["MsgDelegate", "delegate"],
    ["MsgUndelegate", "undelegate"],
    ["MsgCancelUnbondingDelegation", "cancel_undelegation"]
  ])("reads a %s as a %s at its validator", (name, type) => {
    expect(deriveStakeChanges(buildBlock([{ messages: [stakingMessage(name)] }]))).toEqual({
      height: HEIGHT,
      changes: [{ ordinal: 0, txIndex: 0, type, delegator: DELEGATOR, validator: OPERATOR_ACCOUNT, otherValidator: null, amount: "5000000" }]
    });
  });

  it("splits a redelegation into the stake leaving one validator and reaching the other", () => {
    expect(deriveStakeChanges(buildBlock([{ messages: [redelegation()] }])).changes).toEqual([
      {
        ordinal: 0,
        txIndex: 0,
        type: "redelegate_out",
        delegator: DELEGATOR,
        validator: OPERATOR_ACCOUNT,
        otherValidator: OTHER_OPERATOR_ACCOUNT,
        amount: "7"
      },
      {
        ordinal: 1,
        txIndex: 0,
        type: "redelegate_in",
        delegator: DELEGATOR,
        validator: OTHER_OPERATOR_ACCOUNT,
        otherValidator: OPERATOR_ACCOUNT,
        amount: "7"
      }
    ]);
  });

  it("reads the stake a new validator starts with as its operator's delegation, though newer chains leave out the delegator", () => {
    const creation = stakingMessage("MsgCreateValidator", { delegatorAddress: "", amount: undefined, value: { denom: "uakt", amount: "1000000" } });

    expect(deriveStakeChanges(buildBlock([{ messages: [creation] }])).changes).toEqual([
      { ordinal: 0, txIndex: 0, type: "delegate", delegator: OPERATOR_ACCOUNT, validator: OPERATOR_ACCOUNT, otherValidator: null, amount: "1000000" }
    ]);
  });

  it("reads the movements sent through authz and skips failed transactions and other messages", () => {
    const { typeUrl, body } = stakingMessage("MsgUndelegate");
    const block = buildBlock([
      { messages: [redelegation(), { typeUrl: "/cosmos.bank.v1beta1.MsgSend", body: { amount: [] } }] },
      { code: 5, messages: [stakingMessage("MsgDelegate")] },
      { messages: [{ typeUrl: MSG_EXEC_TYPE_URL, body: { msgs: [{ typeUrl, decoded: body }] } }, stakingMessage("MsgDelegate")] }
    ]);

    expect(deriveStakeChanges(block).changes.map(({ type, txIndex, ordinal }) => [type, txIndex, ordinal])).toEqual([
      ["redelegate_out", 0, 0],
      ["redelegate_in", 0, 1],
      ["undelegate", 2, 4],
      ["delegate", 2, 6]
    ]);
  });

  it("gives a movement the same ordinal whether or not the messages before it can be read", () => {
    const { typeUrl, body } = stakingMessage("MsgUndelegate");
    const ordinalsAfter = (...before: Array<{ typeUrl: string; body: unknown }>) =>
      deriveStakeChanges(buildBlock([{ messages: [...before, stakingMessage("MsgDelegate")] }])).changes.at(-1)?.ordinal;

    expect(ordinalsAfter(redelegation({ amount: {} }))).toBe(ordinalsAfter(redelegation()));
    expect(ordinalsAfter({ typeUrl: MSG_EXEC_TYPE_URL, body: { msgs: [{ typeUrl, decoded: null }] } })).toBe(
      ordinalsAfter({ typeUrl: MSG_EXEC_TYPE_URL, body: { msgs: [{ typeUrl, decoded: body }] } })
    );
  });

  it.each([
    ["a delegation without a delegator", stakingMessage("MsgDelegate", { delegatorAddress: "" })],
    ["a delegation without a validator", stakingMessage("MsgDelegate", { validatorAddress: undefined })],
    ["a delegation to an address that cannot be read", stakingMessage("MsgDelegate", { validatorAddress: "akashvaloper1nope" })],
    ["a delegation without an amount", stakingMessage("MsgDelegate", { amount: undefined })],
    ["a delegation of a fraction", stakingMessage("MsgDelegate", { amount: { denom: "uakt", amount: "1.5" } })],
    ["a delegation longer than the column", stakingMessage("MsgDelegate", { amount: { denom: "uakt", amount: "9".repeat(39) } })],
    ["a redelegation without a delegator", redelegation({ delegatorAddress: "" })],
    ["a redelegation without a source", redelegation({ validatorSrcAddress: "" })],
    ["a redelegation without a destination", redelegation({ validatorDstAddress: "" })],
    ["a redelegation without an amount", redelegation({ amount: {} })],
    ["a creation without an operator", stakingMessage("MsgCreateValidator", { validatorAddress: "", value: { denom: "uakt", amount: "1" } })],
    ["a creation without a value", stakingMessage("MsgCreateValidator")],
    ["a message without a body", { ...stakingMessage("MsgDelegate"), body: null }]
  ])("skips %s", (_case, message) => {
    expect(deriveStakeChanges(buildBlock([{ messages: [message] }])).changes).toEqual([]);
  });
});

describe(collectStakeChangeAddresses.name, () => {
  it("collects delegators and validators once each across the blocks", () => {
    const blocks = [buildBlock([{ messages: [redelegation()] }]), buildBlock([{ messages: [stakingMessage("MsgDelegate")] }])].map(deriveStakeChanges);

    expect([...collectStakeChangeAddresses(blocks)].sort()).toEqual([DELEGATOR, OPERATOR_ACCOUNT, OTHER_OPERATOR_ACCOUNT].sort());
  });
});

function stakingMessage(name: string, overrides: Record<string, unknown> = {}) {
  return {
    typeUrl: `/cosmos.staking.v1beta1.${name}`,
    body: { delegatorAddress: DELEGATOR, validatorAddress: OPERATOR, amount: { denom: "uakt", amount: "5000000" }, ...overrides }
  };
}

function redelegation(overrides: Record<string, unknown> = {}) {
  return stakingMessage("MsgBeginRedelegate", {
    validatorAddress: undefined,
    validatorSrcAddress: OPERATOR,
    validatorDstAddress: OTHER_OPERATOR,
    amount: { denom: "uakt", amount: "7" },
    ...overrides
  });
}

function buildBlock(transactions: Array<{ code?: number; messages: Array<{ typeUrl: string; body: unknown }> }>): DecodedBlock {
  return mock<DecodedBlock>({
    height: HEIGHT,
    transactions: transactions.map(({ code = 0, messages }, index) =>
      mock<DecodedTransaction>({ index, code, messages: messages.map(message => mock<DecodedMessage>(message)) })
    )
  });
}
