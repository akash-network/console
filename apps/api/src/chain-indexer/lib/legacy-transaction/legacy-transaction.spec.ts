import { describe, expect, it } from "vitest";

import { sumUaktFee, toLegacyError, toLegacyMessage, toLegacyMessageId } from "./legacy-transaction";

describe(sumUaktFee.name, () => {
  it("sums only the uakt coins of a fee", () => {
    expect(
      sumUaktFee([
        { denom: "uakt", amount: "300" },
        { denom: "uusdc", amount: "999" },
        { denom: "uakt", amount: "200" }
      ])
    ).toBe(500);
  });

  it("is zero for a fee without uakt", () => {
    expect(sumUaktFee([])).toBe(0);
    expect(sumUaktFee([{ denom: "uact", amount: "7" }])).toBe(0);
  });
});

describe(toLegacyMessageId.name, () => {
  it("names a message by its transaction hash and position", () => {
    expect(toLegacyMessageId("AB12", 3)).toBe("AB12-3");
  });
});

describe(toLegacyMessage.name, () => {
  it("carries the type and the amount as a whole number", () => {
    expect(toLegacyMessage("AB12", { index: 1, type: "/cosmos.bank.v1beta1.MsgSend", amount: { denom: "uakt", amount: "2500" } })).toEqual({
      id: "AB12-1",
      type: "/cosmos.bank.v1beta1.MsgSend",
      amount: 2500
    });
  });

  it("reports zero for a message that moves no amount", () => {
    expect(toLegacyMessage("AB12", { index: 0, type: "/cosmos.gov.v1.MsgVote", amount: null })).toEqual({
      id: "AB12-0",
      type: "/cosmos.gov.v1.MsgVote",
      amount: 0
    });
  });
});

describe(toLegacyError.name, () => {
  it("reports the log of a failed transaction", () => {
    expect(toLegacyError({ code: 11, error: "out of gas" })).toBe("out of gas");
  });

  it("reports no error for a successful transaction, whatever log it carries", () => {
    expect(toLegacyError({ code: 0, error: null })).toBeNull();
    expect(toLegacyError({ code: 0, error: "ignored" })).toBeNull();
  });

  it("reports no error for a failed transaction without a log", () => {
    expect(toLegacyError({ code: 5, error: null })).toBeNull();
  });
});
