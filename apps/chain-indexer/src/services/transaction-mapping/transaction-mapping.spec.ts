import { describe, expect, it } from "vitest";

import type { MessageRow, TransactionRow } from "@src/services/transaction-mapping/transaction-mapping";
import { groupMessagesByTransaction, toBlockTransaction, toHex } from "@src/services/transaction-mapping/transaction-mapping";

const MSG_SEND = "/cosmos.bank.v1beta1.MsgSend";
const MSG_DEPOSIT = "/akash.escrow.v1.MsgAccountDeposit";

describe(toHex.name, () => {
  it("serves bytes as uppercase hex", () => {
    expect(toHex(Buffer.from("ab0f", "hex"))).toBe("AB0F");
  });
});

describe(groupMessagesByTransaction.name, () => {
  it("groups message rows under their transaction index and keeps their order", () => {
    const first = buildMessage({ txIndex: 0, index: 0 });
    const second = buildMessage({ txIndex: 1, index: 0 });
    const third = buildMessage({ txIndex: 0, index: 1 });

    const grouped = groupMessagesByTransaction([first, second, third]);

    expect([...grouped.entries()]).toEqual([
      [0, [first, third]],
      [1, [second]]
    ]);
  });
});

describe(toBlockTransaction.name, () => {
  it("maps a successful transaction with its memo and each message's amount", () => {
    const transaction = buildTransaction({ memo: "rent" });
    const messages = [
      buildMessage({ index: 0, type: MSG_SEND, amount: [{ denom: "uakt", amount: "250" }] }),
      buildMessage({ index: 1, type: MSG_DEPOSIT, deposit: { amount: { denom: "uact", amount: "7" } } }),
      buildMessage({ index: 2, type: "/cosmos.gov.v1.MsgVote" })
    ];

    expect(toBlockTransaction(transaction, messages)).toEqual({
      index: 4,
      hash: "BB00",
      code: 0,
      error: null,
      gasUsed: 100,
      gasWanted: 200,
      fee: [{ denom: "uakt", amount: "5" }],
      memo: "rent",
      messages: [
        { index: 0, type: MSG_SEND, amount: { denom: "uakt", amount: "250" } },
        { index: 1, type: MSG_DEPOSIT, amount: { denom: "uact", amount: "7" } },
        { index: 2, type: "/cosmos.gov.v1.MsgVote", amount: null }
      ]
    });
  });

  it("carries the error log of a failed transaction and drops the deposit it did not make", () => {
    const transaction = buildTransaction({ code: 11, errorLog: "out of gas" });
    const messages = [
      buildMessage({ index: 0, type: MSG_SEND, amount: [{ denom: "uakt", amount: "250" }] }),
      buildMessage({ index: 1, type: MSG_DEPOSIT, deposit: { amount: { denom: "uact", amount: "7" } } })
    ];

    const mapped = toBlockTransaction(transaction, messages);

    expect(mapped).toMatchObject({ code: 11, error: "out of gas", memo: null });
    expect(mapped.messages).toEqual([
      { index: 0, type: MSG_SEND, amount: { denom: "uakt", amount: "250" } },
      { index: 1, type: MSG_DEPOSIT, amount: null }
    ]);
  });

  function buildTransaction(overrides: Partial<TransactionRow>): TransactionRow {
    return {
      index: 4,
      hash: Buffer.from("bb00", "hex"),
      code: 0,
      errorLog: null,
      gasUsed: 100,
      gasWanted: 200,
      fee: [{ denom: "uakt", amount: "5" }],
      memo: null,
      ...overrides
    };
  }
});

function buildMessage(overrides: Partial<MessageRow>): MessageRow {
  return { txIndex: 0, index: 0, type: MSG_SEND, amount: undefined, deposit: undefined, ...overrides };
}
