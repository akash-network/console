import { describe, expect, it } from "vitest";

import { MSG_EXEC_TYPE_URL, toExecutedMessages, toExecutedMessageSlots } from "@src/pipeline/msg-exec";

const VOTE = { typeUrl: "/cosmos.gov.v1.MsgVote", body: { voter: "akash1voter" } };
const SEND = { typeUrl: "/cosmos.bank.v1beta1.MsgSend", body: { fromAddress: "akash1from" } };

describe(toExecutedMessages.name, () => {
  it("returns a message that wraps none as it is", () => {
    expect(toExecutedMessages(VOTE)).toEqual([{ ...VOTE, execPath: [] }]);
    expect(toExecutedMessages({ typeUrl: VOTE.typeUrl, body: null })).toEqual([{ typeUrl: VOTE.typeUrl, body: null, execPath: [] }]);
  });

  it("returns the messages inside an exec, nested ones included, with where each stood", () => {
    expect(toExecutedMessages(exec(inner(VOTE), inner(exec(inner(SEND))), inner(VOTE)))).toEqual([
      { ...VOTE, execPath: [0] },
      { ...SEND, execPath: [1, 0] },
      { ...VOTE, execPath: [2] }
    ]);
  });

  it("goes no deeper than the decoder does", () => {
    const tooDeep = exec(inner(VOTE));

    expect(toExecutedMessages(exec(inner(exec(inner(tooDeep)))))).toEqual([{ ...tooDeep, execPath: [0, 0] }]);
  });

  it("leaves out inner messages the decoder could not read", () => {
    expect(toExecutedMessages(exec({ typeUrl: VOTE.typeUrl }, { decoded: VOTE.body }, null, inner(SEND)))).toEqual([{ ...SEND, execPath: [3] }]);
  });

  it("returns nothing for an exec without messages", () => {
    expect(toExecutedMessages({ typeUrl: MSG_EXEC_TYPE_URL, body: null })).toEqual([]);
    expect(toExecutedMessages({ typeUrl: MSG_EXEC_TYPE_URL, body: { msgs: "none" } })).toEqual([]);
  });

  it("keeps the place of an inner message the decoder could not read when asked for the slots", () => {
    expect(toExecutedMessageSlots(exec({ typeUrl: VOTE.typeUrl }, inner(SEND)))).toEqual([null, { ...SEND, execPath: [1] }]);
    expect(toExecutedMessageSlots({ typeUrl: MSG_EXEC_TYPE_URL, body: null })).toEqual([null]);
  });

  function exec(...msgs: unknown[]) {
    return { typeUrl: MSG_EXEC_TYPE_URL, body: { grantee: "akash1grantee", msgs } };
  }

  function inner({ typeUrl, body }: { typeUrl: string; body: unknown }) {
    return { typeUrl, decoded: body };
  }
});
