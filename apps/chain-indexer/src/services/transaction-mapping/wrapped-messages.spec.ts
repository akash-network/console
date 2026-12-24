import { toBase64 } from "@cosmjs/encoding";
import { Registry } from "@cosmjs/proto-signing";
import { MsgExec } from "cosmjs-types/cosmos/authz/v1beta1/tx";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { describe, expect, it } from "vitest";

import { registeredProtoTypes } from "@src/proto/type-catalog";
import { withDecodedWrappedMessages } from "@src/services/transaction-mapping/wrapped-messages";

const EXEC = "/cosmos.authz.v1beta1.MsgExec";
const SEND = "/cosmos.bank.v1beta1.MsgSend";
const SEND_BYTES = MsgSend.encode(
  MsgSend.fromPartial({ fromAddress: "akash1from", toAddress: "akash1to", amount: [{ denom: "uakt", amount: "25" }] })
).finish();
const SEND_JSON = { from_address: "akash1from", to_address: "akash1to", amount: [{ denom: "uakt", amount: "25" }] };

describe(withDecodedWrappedMessages.name, () => {
  it("adds what a wrapped message says next to its bytes", () => {
    const { registry } = setup();
    const wrapped = { type_url: SEND, value: toBase64(SEND_BYTES) };

    expect(withDecodedWrappedMessages(registry, { grantee: "akash1grantee", msgs: [wrapped] })).toEqual({
      grantee: "akash1grantee",
      msgs: [{ ...wrapped, decoded: SEND_JSON }]
    });
  });

  it("reads the camelCase form of a type URL too", () => {
    const { registry } = setup();
    const wrapped = { typeUrl: SEND, value: toBase64(SEND_BYTES) };

    expect(withDecodedWrappedMessages(registry, { clientState: wrapped })).toEqual({ clientState: { ...wrapped, decoded: SEND_JSON } });
  });

  it("follows a message wrapped several times, up to three levels", () => {
    const { registry } = setup();

    expect(decodedTypesOf(withDecodedWrappedMessages(registry, wrapInExec(2)))).toEqual([EXEC, EXEC, SEND]);
    expect(decodedTypesOf(withDecodedWrappedMessages(registry, wrapInExec(3)))).toEqual([EXEC, EXEC, EXEC, null]);
  });

  it("says null for a type it does not know and for bytes that are not that type", () => {
    const { registry } = setup();
    const unknown = { type_url: "/example.v1.MsgUnknown", value: "CgA=" };
    const broken = { type_url: SEND, value: toBase64(new Uint8Array([0xff, 0xff, 0xff])) };

    expect(withDecodedWrappedMessages(registry, [unknown, broken])).toEqual([
      { ...unknown, decoded: null },
      { ...broken, decoded: null }
    ]);
  });

  it("leaves everything else as it is", () => {
    const { registry } = setup();
    const data = {
      attributes: [{ key: "region", value: "us-west" }],
      typeOnly: { type_url: SEND },
      notBase64: { type_url: SEND, value: "not base64!" },
      count: 3,
      nothing: null
    };

    expect(withDecodedWrappedMessages(registry, data)).toEqual(data);
    expect(withDecodedWrappedMessages(registry, null)).toBeNull();
  });

  function decodedTypesOf(value: unknown): Array<string | null> {
    const { type_url: typeUrl, decoded } = value as { type_url: string; decoded: { msgs?: unknown[] } | null };
    if (decoded === null) return [null];
    return [typeUrl, ...(decoded.msgs ?? []).flatMap(decodedTypesOf)];
  }

  function wrapInExec(levels: number): { type_url: string; value: string } {
    let message = { typeUrl: SEND, value: SEND_BYTES };
    for (let level = 0; level < levels; level++) {
      message = { typeUrl: EXEC, value: MsgExec.encode(MsgExec.fromPartial({ grantee: "akash1grantee", msgs: [message] })).finish() };
    }
    return { type_url: message.typeUrl, value: toBase64(message.value) };
  }

  function setup() {
    return { registry: new Registry(registeredProtoTypes) };
  }
});
