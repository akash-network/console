import { describe, expect, it } from "vitest";

import { deriveMessageAmount } from "@src/services/transaction-mapping/message-amount";

describe(deriveMessageAmount.name, () => {
  it.each(["/cosmos.bank.v1beta1.MsgSend", "/cosmos.distribution.v1beta1.MsgFundCommunityPool", "/cosmos.gov.v1beta1.MsgDeposit"])(
    "reads the uakt among the coins of %s, even in a failed transaction",
    type => {
      const fields = {
        amount: [
          { denom: "uact", amount: "7" },
          { denom: "uakt", amount: "25" }
        ],
        deposit: undefined
      };

      expect(deriveMessageAmount(type, fields, false)).toEqual({ denom: "uakt", amount: "25" });
    }
  );

  it("reads no amount from a transfer that moves no uakt or carries malformed coins", () => {
    const type = "/cosmos.bank.v1beta1.MsgSend";

    expect(deriveMessageAmount(type, { amount: [{ denom: "uact", amount: "7" }], deposit: undefined }, true)).toBeNull();
    expect(deriveMessageAmount(type, { amount: [null, "25uakt", { denom: "uakt", amount: 25 }, { denom: 1, amount: "25" }], deposit: undefined }, true)).toBeNull();
    expect(deriveMessageAmount(type, { amount: { denom: "uakt", amount: "25" }, deposit: undefined }, true)).toBeNull();
  });

  it.each(["/cosmos.staking.v1beta1.MsgDelegate", "/cosmos.staking.v1beta1.MsgUndelegate", "/cosmos.staking.v1beta1.MsgBeginRedelegate"])(
    "reads the coin of %s only when it is uakt",
    type => {
      expect(deriveMessageAmount(type, { amount: { denom: "uakt", amount: "9" }, deposit: undefined }, false)).toEqual({ denom: "uakt", amount: "9" });
      expect(deriveMessageAmount(type, { amount: { denom: "uact", amount: "9" }, deposit: undefined }, true)).toBeNull();
      expect(deriveMessageAmount(type, { amount: [{ denom: "uakt", amount: "9" }], deposit: undefined }, true)).toBeNull();
    }
  );

  it.each(["/akash.deployment.v1beta1.MsgDepositDeployment", "/akash.deployment.v1beta2.MsgDepositDeployment", "/akash.deployment.v1beta3.MsgDepositDeployment"])(
    "reads the coin of %s in any denom, dropping its type tag, only when the transaction succeeded",
    type => {
      const fields = { amount: { $type: "cosmos.base.v1beta1.Coin", denom: "uusdc", amount: "500" }, deposit: undefined };

      expect(deriveMessageAmount(type, fields, true)).toEqual({ denom: "uusdc", amount: "500" });
      expect(deriveMessageAmount(type, fields, false)).toBeNull();
    }
  );

  it("reads the deposited coin of an escrow account deposit only when the transaction succeeded", () => {
    const type = "/akash.escrow.v1.MsgAccountDeposit";
    const fields = { amount: undefined, deposit: { amount: { denom: "uact", amount: "500000" }, sources: [2] } };

    expect(deriveMessageAmount(type, fields, true)).toEqual({ denom: "uact", amount: "500000" });
    expect(deriveMessageAmount(type, fields, false)).toBeNull();
    expect(deriveMessageAmount(type, { amount: { denom: "uact", amount: "1" }, deposit: [fields.deposit] }, true)).toBeNull();
    expect(deriveMessageAmount(type, { amount: undefined, deposit: null }, true)).toBeNull();
  });

  it("reads no amount from any other message", () => {
    expect(deriveMessageAmount("/akash.market.v1beta5.MsgCreateBid", { amount: { denom: "uakt", amount: "5" }, deposit: undefined }, true)).toBeNull();
  });
});
