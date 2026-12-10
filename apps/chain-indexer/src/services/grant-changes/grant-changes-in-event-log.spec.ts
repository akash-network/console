import { describe, expect, it } from "vitest";

import type { BlockEventLog } from "@src/db/schema";
import type { ExplorerEvent } from "@src/events/explorer-events";
import { findGrantChangesInEventLog } from "./grant-changes-in-event-log";

const GRANTER = "akash1granter";
const GRANTEE = "akash1grantee";
const MSG_TYPE_URL = "/akash.escrow.v1.MsgAccountDeposit";
const GRANT = { granter: GRANTER, grantee: GRANTEE, msgTypeUrl: MSG_TYPE_URL };

describe(findGrantChangesInEventLog.name, () => {
  it("finds the messages whose grant or revoke event names the granter, the grantee and the message type", () => {
    const log = buildLog([
      { index: 0, events: [grantEvent({ msgIndex: 1 })] },
      { index: 1, events: [grantEvent({ msgIndex: 0, type: "cosmos.authz.v1beta1.EventRevoke" })] }
    ]);

    expect(findGrantChangesInEventLog(log, GRANT)).toEqual([
      { txIndex: 0, msgIndex: 1, spentByGranter: [], receivedByGranter: [] },
      { txIndex: 1, msgIndex: 0, spentByGranter: [], receivedByGranter: [] }
    ]);
  });

  it("leaves out an event of another granter, grantee or message type, of another kind, and one that names no message", () => {
    const log = buildLog([
      {
        index: 0,
        events: [
          grantEvent({ msgIndex: 0, granter: "akash1other" }),
          grantEvent({ msgIndex: 1, grantee: "akash1other" }),
          grantEvent({ msgIndex: 2, msgTypeUrl: "/cosmos.bank.v1beta1.MsgSend" }),
          grantEvent({ msgIndex: 3, type: "cosmos.feegrant.v1beta1.EventGrant" }),
          grantEvent({ msgIndex: null })
        ]
      }
    ]);

    expect(findGrantChangesInEventLog(log, GRANT)).toEqual([]);
  });

  it("matches the parties as the JSON strings typed events carry, not as bare addresses", () => {
    const bareGrant: ExplorerEvent = {
      index: 0,
      type: "cosmos.authz.v1beta1.EventGrant",
      msgIndex: 0,
      attributes: [
        ["granter", GRANTER],
        ["grantee", GRANTEE],
        ["msg_type_url", MSG_TYPE_URL],
        ["msg_index", "0"]
      ]
    };

    expect(findGrantChangesInEventLog(buildLog([{ index: 0, events: [bareGrant] }]), GRANT)).toEqual([]);
  });

  it("lists a message once however many grant events it emitted, and a transaction's messages in their order", () => {
    const log = buildLog([{ index: 0, events: [grantEvent({ msgIndex: 2 }), grantEvent({ msgIndex: 0 }), grantEvent({ msgIndex: 2, index: 9 })] }]);

    expect(findGrantChangesInEventLog(log, GRANT).map(change => change.msgIndex)).toEqual([0, 2]);
  });

  it("lists transactions in block order whatever order the log holds them in", () => {
    const log = buildLog([
      { index: 3, events: [grantEvent({ msgIndex: 0 })] },
      { index: 1, events: [grantEvent({ msgIndex: 0 })] }
    ]);

    expect(findGrantChangesInEventLog(log, GRANT).map(change => change.txIndex)).toEqual([1, 3]);
  });

  it("collects the coins the message's bank events took from and gave to the granter, in event order", () => {
    const log = buildLog([
      {
        index: 0,
        events: [
          coinEvent({ index: 7, type: "coin_received", owner: GRANTER, amount: "30uakt", msgIndex: 0 }),
          coinEvent({ index: 5, type: "coin_spent", owner: GRANTER, amount: "20uakt", msgIndex: 0 }),
          coinEvent({ index: 2, type: "coin_spent", owner: GRANTER, amount: "10uakt", msgIndex: 0 }),
          grantEvent({ msgIndex: 0, index: 8 }),
          coinEvent({ index: 9, type: "coin_received", owner: GRANTER, amount: "40uakt,5uact", msgIndex: 0 })
        ]
      }
    ]);

    expect(findGrantChangesInEventLog(log, GRANT)).toEqual([
      { txIndex: 0, msgIndex: 0, spentByGranter: ["10uakt", "20uakt"], receivedByGranter: ["30uakt", "40uakt,5uact"] }
    ]);
  });

  it("leaves out coins of another account, of another message, of the fee, and of another transaction", () => {
    const log = buildLog([
      {
        index: 0,
        events: [
          grantEvent({ msgIndex: 0 }),
          coinEvent({ index: 1, type: "coin_spent", owner: "akash1other", amount: "1uakt", msgIndex: 0 }),
          coinEvent({ index: 2, type: "coin_received", owner: "akash1other", amount: "2uakt", msgIndex: 0 }),
          coinEvent({ index: 3, type: "coin_spent", owner: GRANTER, amount: "3uakt", msgIndex: 1 }),
          coinEvent({ index: 4, type: "coin_spent", owner: GRANTER, amount: "4uakt", msgIndex: null }),
          coinEvent({ index: 5, type: "coin_received", owner: GRANTER, amount: "5uakt", msgIndex: 1 }),
          coinEvent({ index: 6, type: "transfer", owner: GRANTER, amount: "6uakt", msgIndex: 0 })
        ]
      },
      { index: 1, events: [coinEvent({ index: 0, type: "coin_spent", owner: GRANTER, amount: "7uakt", msgIndex: 0 })] }
    ]);

    expect(findGrantChangesInEventLog(log, GRANT)).toEqual([{ txIndex: 0, msgIndex: 0, spentByGranter: [], receivedByGranter: [] }]);
  });

  it("does not take a receipt for a spend or a spend for a receipt", () => {
    const spentWithReceiverKey: ExplorerEvent = {
      index: 1,
      type: "coin_spent",
      msgIndex: 0,
      attributes: [
        ["receiver", GRANTER],
        ["amount", "1uakt"]
      ]
    };
    const receivedWithSpenderKey: ExplorerEvent = {
      index: 2,
      type: "coin_received",
      msgIndex: 0,
      attributes: [
        ["spender", GRANTER],
        ["amount", "2uakt"]
      ]
    };
    const log = buildLog([{ index: 0, events: [grantEvent({ msgIndex: 0 }), spentWithReceiverKey, receivedWithSpenderKey] }]);

    expect(findGrantChangesInEventLog(log, GRANT)).toEqual([{ txIndex: 0, msgIndex: 0, spentByGranter: [], receivedByGranter: [] }]);
  });

  it("ignores the block's own events", () => {
    const log: BlockEventLog = { block: [grantEvent({ msgIndex: 0 })], transactions: [] };

    expect(findGrantChangesInEventLog(log, GRANT)).toEqual([]);
  });

  function buildLog(transactions: BlockEventLog["transactions"]): BlockEventLog {
    return { block: [], transactions };
  }

  function grantEvent(input: {
    msgIndex: number | null;
    index?: number;
    type?: string;
    granter?: string;
    grantee?: string;
    msgTypeUrl?: string;
  }): ExplorerEvent {
    const attributes: [string, string][] = [
      ["granter", JSON.stringify(input.granter ?? GRANTER)],
      ["grantee", JSON.stringify(input.grantee ?? GRANTEE)],
      ["msg_type_url", JSON.stringify(input.msgTypeUrl ?? MSG_TYPE_URL)]
    ];
    return {
      index: input.index ?? 0,
      type: input.type ?? "cosmos.authz.v1beta1.EventGrant",
      msgIndex: input.msgIndex,
      attributes: input.msgIndex === null ? attributes : [...attributes, ["msg_index", String(input.msgIndex)]]
    };
  }

  function coinEvent(input: { index: number; type: string; owner: string; amount: string; msgIndex: number | null }): ExplorerEvent {
    return {
      index: input.index,
      type: input.type,
      msgIndex: input.msgIndex,
      attributes: [
        [input.type === "coin_spent" ? "spender" : "receiver", input.owner],
        ["amount", input.amount]
      ]
    };
  }
});
