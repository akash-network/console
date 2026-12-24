import type { GeneratedType } from "@cosmjs/proto-signing";
import { Registry } from "@cosmjs/proto-signing";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { MsgExecuteContract, MsgInstantiateContract } from "cosmjs-types/cosmwasm/wasm/v1/tx";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { registeredProtoTypes } from "@src/proto/type-catalog";
import { rawMessageToProtoJson } from "@src/services/transaction-mapping/raw-message-proto-json";

describe(rawMessageToProtoJson.name, () => {
  it("decodes a contract call the block decoder leaves out, with its call payload in base64", () => {
    const { registry } = setup();
    const value = MsgExecuteContract.encode(
      MsgExecuteContract.fromPartial({
        sender: "akash1sender",
        contract: "akash1contract",
        msg: Buffer.from('{"update_price_feeds":{}}'),
        funds: [{ denom: "uakt", amount: "1" }]
      })
    ).finish();

    expect(rawMessageToProtoJson(registry, { typeUrl: MsgExecuteContract.typeUrl, value })).toEqual({
      sender: "akash1sender",
      contract: "akash1contract",
      msg: Buffer.from('{"update_price_feeds":{}}').toString("base64"),
      funds: [{ denom: "uakt", amount: "1" }]
    });
  });

  it("decodes the other contract messages too", () => {
    const { registry } = setup();
    const value = MsgInstantiateContract.encode(MsgInstantiateContract.fromPartial({ sender: "akash1sender", codeId: 7n, label: "oracle" })).finish();

    expect(rawMessageToProtoJson(registry, { typeUrl: MsgInstantiateContract.typeUrl, value })).toMatchObject({
      sender: "akash1sender",
      codeId: "7",
      label: "oracle"
    });
  });

  it("decodes a registered type from its bytes", () => {
    const { registry } = setup();
    const value = MsgSend.encode(MsgSend.fromPartial({ fromAddress: "akash1from", toAddress: "akash1to", amount: [{ denom: "uakt", amount: "25" }] })).finish();

    expect(rawMessageToProtoJson(registry, { typeUrl: "/cosmos.bank.v1beta1.MsgSend", value })).toEqual({
      from_address: "akash1from",
      to_address: "akash1to",
      amount: [{ denom: "uakt", amount: "25" }]
    });
  });

  it("returns null for a type nothing installed can decode", () => {
    const { registry } = setup();

    expect(rawMessageToProtoJson(registry, { typeUrl: "/akash.unknown.v1.MsgMystery", value: new Uint8Array([1, 2, 3]) })).toBeNull();
  });

  it("returns null for a registered type that cannot be written as JSON", () => {
    const decodeOnly = mock<GeneratedType>();
    const registry = new Registry([["/test.v1.MsgDecodeOnly", { decode: decodeOnly.decode } as GeneratedType]]);

    expect(rawMessageToProtoJson(registry, { typeUrl: "/test.v1.MsgDecodeOnly", value: new Uint8Array() })).toBeNull();
  });

  it("returns null when the bytes are not a message of that type", () => {
    const { registry } = setup();

    expect(rawMessageToProtoJson(registry, { typeUrl: MsgExecuteContract.typeUrl, value: new Uint8Array([0xff, 0xff, 0xff]) })).toBeNull();
  });

  function setup() {
    return { registry: new Registry(registeredProtoTypes) };
  }
});
