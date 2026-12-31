import { toBase64 } from "@cosmjs/encoding";
import { Registry } from "@cosmjs/proto-signing";
import { MsgRecoverClient } from "cosmjs-types/ibc/core/client/v1/tx";
import { describe, expect, it } from "vitest";

import { readProposalContent } from "@src/gov/proposal-content";
import { registeredProtoTypes } from "@src/proto/type-catalog";

const TEXT_TYPE = "/cosmos.gov.v1beta1.TextProposal";
const SPEND_TYPE = "/cosmos.distribution.v1beta1.MsgCommunityPoolSpend";
const LEGACY_TYPE = "/cosmos.gov.v1.MsgExecLegacyContent";

describe(readProposalContent.name, () => {
  it("reads the title and description a v1beta1 proposal keeps inside its content", () => {
    const { registry, encode } = setup();
    const stored = encode(TEXT_TYPE, { title: "Fund events", description: "Go to more events" });

    expect(readProposalContent(stored, registry)).toEqual({
      title: "Fund events",
      summary: "Go to more events",
      messages: [{ type: TEXT_TYPE, content: { title: "Fund events", description: "Go to more events" } }]
    });
  });

  it("reads every message of a v1 proposal, whose title is stored beside them", () => {
    const { registry, encode } = setup();
    const spend = { authority: "akash1gov", recipient: "akash1team", amount: [{ denom: "uakt", amount: "5000" }] };

    expect(readProposalContent([encode(SPEND_TYPE, spend), encode(SPEND_TYPE, spend)], registry)).toEqual({
      title: null,
      summary: null,
      messages: [
        { type: SPEND_TYPE, content: spend },
        { type: SPEND_TYPE, content: spend }
      ]
    });
  });

  it("unwraps a v1beta1 content submitted as a v1 message", () => {
    const { registry, encode } = setup();
    const inner = registry.encodeAsAny({ typeUrl: TEXT_TYPE, value: { title: "Wrapped", description: "Inside" } });

    expect(readProposalContent([encode(LEGACY_TYPE, { content: inner, authority: "akash1gov" })], registry)).toEqual({
      title: "Wrapped",
      summary: "Inside",
      messages: [{ type: TEXT_TYPE, content: { title: "Wrapped", description: "Inside" } }]
    });
  });

  it("reads the title of a v1beta1 content whose type no longer exists", () => {
    const { registry, encode } = setup();
    const { value } = encode(TEXT_TYPE, { title: "Revive the client", description: "It expired" });

    expect(readProposalContent({ typeUrl: "/ibc.core.client.v1.ClientUpdateProposal", value }, registry)).toMatchObject({
      title: "Revive the client",
      summary: "It expired"
    });
  });

  it("reads messages that are left undecoded in transactions", () => {
    const { registry } = setup();
    const message = MsgRecoverClient.fromPartial({ subjectClientId: "07-tendermint-1", substituteClientId: "07-tendermint-2", signer: "akash1gov" });
    const stored = [{ typeUrl: "/ibc.core.client.v1.MsgRecoverClient", value: toBase64(MsgRecoverClient.encode(message).finish()) }];

    expect(readProposalContent(stored, registry).messages[0].content).toEqual({
      subjectClientId: "07-tendermint-1",
      substituteClientId: "07-tendermint-2",
      signer: "akash1gov"
    });
  });

  it.each([
    ["has an unknown type", { typeUrl: "/cosmwasm.wasm.v1.MsgMadeUp", value: "AQID" }],
    ["is not valid base64", { typeUrl: TEXT_TYPE, value: "%%%" }],
    ["has no value", { typeUrl: TEXT_TYPE }]
  ])("names the type of a message that %s and leaves its content out", (_, message) => {
    const { registry } = setup();

    expect(readProposalContent([message], registry)).toEqual({ title: null, summary: null, messages: [{ type: message.typeUrl, content: null }] });
  });

  it("leaves out a content too large to serve", () => {
    const { registry, encode } = setup();
    const stored = encode(TEXT_TYPE, { title: "Large", description: "x".repeat(256 * 1024) });

    expect(readProposalContent(stored, registry).messages).toEqual([{ type: TEXT_TYPE, content: null }]);
  });

  it("treats an empty title as none", () => {
    const { registry, encode } = setup();

    expect(readProposalContent(encode(TEXT_TYPE, { title: "", description: "" }), registry)).toMatchObject({ title: null, summary: null });
  });

  it.each([[null], [undefined], [[]], ["text"], [[null, { other: 1 }, { typeUrl: 5 }]]])("finds no message in %j", stored => {
    const { registry } = setup();

    expect(readProposalContent(stored, registry)).toEqual({ title: null, summary: null, messages: [] });
  });

  function setup() {
    const registry = new Registry(registeredProtoTypes);
    const encode = (typeUrl: string, value: object) => ({ typeUrl, value: toBase64(registry.encode({ typeUrl, value })) });

    return { registry, encode };
  }
});
