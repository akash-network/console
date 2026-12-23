import { describe, expect, it } from "vitest";

import type { ExplorerEvent } from "@src/events/explorer-events";
import { readIbcTransferChanges } from "@src/ibc/ibc-transfer-events";
import { denomOfPath } from "@src/services/tokens/token-denom";

const SEND = { denom: "uakt", amount: "25", sender: "akash1a", receiver: "osmo1b" };
const ARRIVAL = { denom: "uosmo", amount: "7", sender: "osmo1b", receiver: "akash1a" };
const ACCEPTED = { result: "AQ==" };

describe(readIbcTransferChanges.name, () => {
  it("starts a departure without an outcome", () => {
    expect(readIbcTransferChanges([sendPacket(SEND)])).toEqual({
      started: [{ direction: "out", channel: 9, sequence: 5, ...SEND, outcome: null }],
      settled: []
    });
  });

  it("reads a packet that is only there as hex", () => {
    const [transfer] = readIbcTransferChanges([sendPacket(SEND, { asHex: true })]).started;

    expect(transfer).toMatchObject(SEND);
  });

  it("names a departing token of another chain by the hash of its path", () => {
    const [transfer] = readIbcTransferChanges([sendPacket({ ...SEND, denom: "transfer/channel-0/uatom" })]).started;

    expect(transfer.denom).toBe(denomOfPath("transfer/channel-0/uatom"));
  });

  it("starts an arrival with its outcome, under the denom the token has on Akash", () => {
    expect(readIbcTransferChanges([packetEvent("recv_packet"), acknowledged(ARRIVAL, ACCEPTED)])).toEqual({
      started: [{ direction: "in", channel: 9, sequence: 5, ...ARRIVAL, denom: denomOfPath("transfer/channel-9/uosmo"), outcome: "received" }],
      settled: []
    });
  });

  it.each([
    ["transfer/channel-1/uakt", "uakt"],
    ["transfer/channel-1/transfer/channel-3/ujuno", denomOfPath("transfer/channel-3/ujuno")],
    ["transfer/channel-10/uakt", denomOfPath("transfer/channel-9/transfer/channel-10/uakt")]
  ])("takes the last step off the path of %s only when it returns the way it left", (denom, expected) => {
    expect(readIbcTransferChanges([acknowledged({ ...ARRIVAL, denom }, ACCEPTED)]).started[0].denom).toBe(expected);
  });

  it("tells an arrival that Akash refused, in either form of the acknowledgement", () => {
    const refusal = { error: "ABCI code: 1" };

    expect(readIbcTransferChanges([acknowledged(ARRIVAL, refusal)]).started[0].outcome).toBe("refused");
    expect(readIbcTransferChanges([acknowledged(ARRIVAL, refusal, { asHex: true })]).started[0].outcome).toBe("refused");
    expect(readIbcTransferChanges([acknowledged(ARRIVAL, ACCEPTED, { asHex: true })]).started[0].outcome).toBe("received");
  });

  it("counts no arrival a second relayer brought again", () => {
    expect(readIbcTransferChanges([packetEvent("recv_packet")])).toEqual({ started: [], settled: [] });
  });

  it("settles a departure by what the transfer module says of its acknowledgement", () => {
    const details = event("fungible_token_packet", { sender: "akash1a", acknowledgement: "" });
    const received = event("fungible_token_packet", { success: "\u0001" });
    const refused = event("fungible_token_packet", { error: "ABCI code: 1" });

    expect(readIbcTransferChanges([packetEvent("acknowledge_packet"), details, received]).settled).toEqual([
      { direction: "out", channel: 1, sequence: 5, outcome: "received" }
    ]);
    expect(readIbcTransferChanges([packetEvent("acknowledge_packet"), details, refused]).settled).toEqual([
      { direction: "out", channel: 1, sequence: 5, outcome: "refused" }
    ]);
  });

  it("settles nothing for an acknowledgement a second relayer brought again", () => {
    const arrival = [packetEvent("recv_packet"), event("fungible_token_packet", { success: "true" }), acknowledged(ARRIVAL, ACCEPTED)];

    expect(readIbcTransferChanges([packetEvent("acknowledge_packet")]).settled).toEqual([]);
    expect(readIbcTransferChanges([packetEvent("acknowledge_packet"), ...arrival]).settled).toEqual([]);
  });

  it("settles each departure of a transaction that confirms several", () => {
    const success = event("fungible_token_packet", { success: "\u0001" });

    expect(
      readIbcTransferChanges([
        packetEvent("acknowledge_packet", { packet_sequence: "5" }),
        success,
        packetEvent("acknowledge_packet", { packet_sequence: "6" }),
        success,
        success
      ]).settled.map(({ sequence }) => sequence)
    ).toEqual([5, 6]);
  });

  it("settles a departure that timed out", () => {
    expect(readIbcTransferChanges([packetEvent("timeout_packet")]).settled).toEqual([{ direction: "out", channel: 1, sequence: 5, outcome: "timed_out" }]);
  });

  it("leaves out packets of a contract's own port", () => {
    const port = { packet_src_port: "wasm.akash1contract", packet_dst_port: "wasm.akash1contract" };

    expect(
      readIbcTransferChanges([
        sendPacket(SEND, { attributes: port }),
        packetEvent("timeout_packet", port),
        acknowledged(ARRIVAL, ACCEPTED, { attributes: port })
      ])
    ).toEqual({
      started: [],
      settled: []
    });
  });

  it.each([
    ["without a number for an amount", { ...SEND, amount: "all" }],
    ["with an amount too large to store", { ...SEND, amount: "9".repeat(79) }],
    ["without a denom", { ...SEND, denom: "" }],
    ["without a receiver", { denom: "uakt", amount: "1", sender: "akash1a" }],
    ["that is not a transfer", "hello"]
  ])("leaves out a packet %s", (_, data) => {
    expect(readIbcTransferChanges([sendPacket(data)]).started).toEqual([]);
  });

  it("leaves out a packet whose channel or sequence it cannot read", () => {
    const events = [
      { packet_src_channel: "07-tendermint-1" },
      { packet_src_channel: "" },
      { packet_sequence: "18446744073709551615" },
      { packet_sequence: "x" }
    ];

    expect(events.flatMap(attributes => readIbcTransferChanges([sendPacket(SEND, { attributes })]).started)).toEqual([]);
  });

  it("keeps an address another chain made up within what can be stored", () => {
    const [transfer] = readIbcTransferChanges([sendPacket({ ...SEND, receiver: `\u0000${"x".repeat(200)}` })]).started;

    expect(transfer.receiver).toBe("x".repeat(128));
  });

  it("keeps a denom another chain made up within what can be stored", () => {
    const denom = `\u0000${"x".repeat(200)}`;
    const returning = acknowledged({ ...ARRIVAL, denom: `transfer/channel-1/${denom}` }, { error: "refused" });

    const { started } = readIbcTransferChanges([returning, sendPacket({ ...SEND, denom })]);

    expect(started.map(transfer => transfer.denom)).toEqual(["x".repeat(128), "x".repeat(128)]);
  });

  function sendPacket(data: unknown, options: { asHex?: boolean; attributes?: Record<string, string> } = {}) {
    return packetEvent("send_packet", { packet_src_channel: "channel-9", ...jsonAttribute("packet_data", data, options.asHex), ...options.attributes });
  }

  function acknowledged(data: unknown, acknowledgement: unknown, options: { asHex?: boolean; attributes?: Record<string, string> } = {}) {
    return packetEvent("write_acknowledgement", {
      ...jsonAttribute("packet_data", data, options.asHex),
      ...jsonAttribute("packet_ack", acknowledgement, options.asHex),
      ...options.attributes
    });
  }

  function jsonAttribute(name: string, value: unknown, asHex = false) {
    const json = JSON.stringify(value);
    return asHex ? { [`${name}_hex`]: Buffer.from(json).toString("hex") } : { [name]: json };
  }

  function packetEvent(type: string, attributes: Record<string, string> = {}) {
    return event(type, {
      packet_sequence: "5",
      packet_src_port: "transfer",
      packet_src_channel: "channel-1",
      packet_dst_port: "transfer",
      packet_dst_channel: "channel-9",
      ...attributes
    });
  }

  function event(type: string, attributes: Record<string, string>): ExplorerEvent {
    return { index: 0, type, msgIndex: null, attributes: Object.entries(attributes) };
  }
});
