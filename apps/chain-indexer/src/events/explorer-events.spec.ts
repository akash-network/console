import { describe, expect, it } from "vitest";

import { toExplorerBlockEvents, toExplorerTxEvents } from "@src/events/explorer-events";
import type { RpcEvent } from "@src/rpc/rpc-types";

describe(toExplorerTxEvents.name, () => {
  it("keeps every event in order with its attributes in order, repeated keys included", () => {
    const events = toExplorerTxEvents([
      event("transfer", [
        ["recipient", "akash1a"],
        ["amount", "1uakt"],
        ["recipient", "akash1b"],
        ["amount", "2uakt"]
      ]),
      event("message", [["action", "/cosmos.bank.v1beta1.MsgMultiSend"]])
    ]);

    expect(events).toEqual([
      {
        index: 0,
        type: "transfer",
        msgIndex: null,
        attributes: [
          ["recipient", "akash1a"],
          ["amount", "1uakt"],
          ["recipient", "akash1b"],
          ["amount", "2uakt"]
        ]
      },
      { index: 1, type: "message", msgIndex: null, attributes: [["action", "/cosmos.bank.v1beta1.MsgMultiSend"]] }
    ]);
  });

  it("links an event to its message through the msg_index attribute", () => {
    const [linked, unreadable] = toExplorerTxEvents([event("transfer", [["msg_index", "2"]]), event("transfer", [["msg_index", "two"]])]);

    expect(linked.msgIndex).toBe(2);
    expect(unreadable.msgIndex).toBeNull();
  });

  it("decodes base64 attributes from older nodes, keeps an empty value and drops NUL characters", () => {
    const [decoded] = toExplorerTxEvents([
      {
        type: "transfer",
        attributes: [
          { key: btoa("sender"), value: btoa("akash1old") },
          { key: "memo\u0000", value: null }
        ]
      }
    ]);

    expect(decoded.attributes).toEqual([
      ["sender", "akash1old"],
      ["memo", ""]
    ]);
  });

  it("keeps an IBC client update's header attribute in place with an empty value", () => {
    const [update] = toExplorerTxEvents([
      event("update_client", [
        ["client_id", "07-tendermint-1"],
        ["header", "0a26".repeat(5_000)]
      ])
    ]);

    expect(update.attributes).toEqual([
      ["client_id", "07-tendermint-1"],
      ["header", ""]
    ]);
  });

  it("returns no events when the node sent none", () => {
    expect(toExplorerTxEvents(undefined)).toEqual([]);
  });
});

describe(toExplorerBlockEvents.name, () => {
  it("drops the events every block emits and keeps the rest at their original positions", () => {
    const events = toExplorerBlockEvents([
      event("commission", [["validator", "akashvaloper1a"]]),
      event("rewards", [["validator", "akashvaloper1a"]]),
      event("slash", [["address", "akashvalcons1a"]]),
      event("coin_spent", [["spender", "akash1fee"]]),
      event("akash.oracle.v2.EventAggregatedPrice", [["price", "1"]]),
      event("active_proposal", [["proposal_id", "7"]])
    ]);

    expect(events.map(({ index, type }) => ({ index, type }))).toEqual([
      { index: 2, type: "slash" },
      { index: 5, type: "active_proposal" }
    ]);
  });
});

function event(type: string, attributes: [string, string][]): RpcEvent {
  return { type, attributes: attributes.map(([key, value]) => ({ key, value })) };
}
