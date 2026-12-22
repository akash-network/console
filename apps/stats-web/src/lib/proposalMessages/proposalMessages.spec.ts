import { describe, expect, it } from "vitest";

import { messageTypeLabel, toRequestedChanges } from "./proposalMessages";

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

describe(toRequestedChanges.name, () => {
  it("reads the amount and recipient of a community pool spend", () => {
    expect(changesOf({ authority: "akash1gov", recipient: "akash1dcf", amount: [{ denom: "uakt", amount: "495177000000" }] })).toEqual([
      { label: "Amount", value: "495,177 AKT" },
      { label: "Recipient", value: "akash1dcf" }
    ]);
  });

  it("reads the version and block of a software upgrade", () => {
    expect(changesOf({ plan: { name: "v2.4.1", height: "29997935", info: "" } })).toEqual([
      { label: "Version", value: "v2.4.1" },
      { label: "At block", value: "29,997,935" }
    ]);
  });

  it("reads each changed parameter", () => {
    expect(
      changesOf({
        changes: [
          { subspace: "gov", key: "votingparams", value: "1w" },
          { subspace: "mint", key: "BlocksPerYear", value: '"5"' }
        ]
      })
    ).toEqual([
      { label: "gov / votingparams", value: "1w" },
      { label: "mint / BlocksPerYear", value: '"5"' }
    ]);
  });

  it("reads nothing from a message of another kind or one that could not be read", () => {
    expect(changesOf({ signer: "akash1gov" })).toEqual([]);
    expect(changesOf(null)).toEqual([]);
  });

  function changesOf(content: Record<string, unknown> | null) {
    return toRequestedChanges({ type: "/any.Msg", content });
  }
});
