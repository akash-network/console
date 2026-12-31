import { describe, expect, it } from "vitest";

import { messageNameOf, messageTypeLabel, toMessageKinds, toMessageOptions } from "./messageTypes";

describe(messageTypeLabel.name, () => {
  it.each([
    ["/cosmos.distribution.v1beta1.MsgCommunityPoolSpend", "Community pool spend"],
    ["/cosmos.params.v1beta1.ParameterChangeProposal", "Parameter change"],
    ["/akash.sink.v1.MsgUpdateParams", "Update params"],
    ["/ibc.core.client.v1.MsgRecoverClient", "Recover client"]
  ])("reads %s as %s", (typeUrl, label) => {
    expect(messageTypeLabel(typeUrl)).toBe(label);
  });
});

describe(messageNameOf.name, () => {
  it("drops the module and version of a type URL and leaves a bare name alone", () => {
    expect(messageNameOf("/akash.market.v1beta5.MsgCreateBid")).toBe("MsgCreateBid");
    expect(messageNameOf("MsgCreateBid")).toBe("MsgCreateBid");
  });
});

describe(toMessageKinds.name, () => {
  it("adds up the versions of a message and puts the most used first", () => {
    const kinds = toMessageKinds([
      countOf("/cosmos.bank.v1beta1.MsgSend", 50, 1),
      countOf("/akash.market.v1beta5.MsgCreateBid", 40, 3),
      countOf("/akash.market.v1beta4.MsgCreateBid", 20, 2)
    ]);

    expect(kinds).toEqual([
      { name: "MsgCreateBid", label: "Create bid", transactionCount: 60, failedCount: 5 },
      { name: "MsgSend", label: "Send", transactionCount: 50, failedCount: 1 }
    ]);
  });
});

describe(toMessageOptions.name, () => {
  it("lists every message once by label", () => {
    const types = [countOf("/cosmos.gov.v1.MsgVote", 0, 0), countOf("/cosmos.gov.v1beta1.MsgVote", 0, 0), countOf("/cosmos.bank.v1beta1.MsgSend", 0, 0)];

    expect(toMessageOptions(types, "MsgSend")).toEqual([
      { value: "MsgSend", label: "Send" },
      { value: "MsgVote", label: "Vote" }
    ]);
  });

  it("keeps a selected message the list does not have", () => {
    expect(toMessageOptions([], "MsgCreateBid")).toEqual([{ value: "MsgCreateBid", label: "Create bid" }]);
    expect(toMessageOptions([], undefined)).toEqual([]);
  });
});

function countOf(type: string, recentTransactionCount: number, recentFailedCount: number) {
  return { type, transactionCount: 1_000, failedCount: 100, recentTransactionCount, recentFailedCount };
}
