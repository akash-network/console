import type { TsProtoGeneratedType } from "@cosmjs/proto-signing";
import { Registry } from "@cosmjs/proto-signing";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { registeredProtoTypes } from "@src/proto/type-catalog";
import { toProtoJson } from "@src/services/transaction-mapping/message-proto-json";

describe(toProtoJson.name, () => {
  it("serves a chain SDK message with its snake_case proto field names", () => {
    const { registry } = setup();
    const body = { amount: [{ denom: "uakt", amount: "25" }], toAddress: "akash1to", fromAddress: "akash1from" };

    expect(toProtoJson(registry, "/cosmos.bank.v1beta1.MsgSend", body)).toEqual({
      from_address: "akash1from",
      to_address: "akash1to",
      amount: [{ denom: "uakt", amount: "25" }]
    });
  });

  it("names enum values and keeps nested ids, 64-bit integers and wrapped messages", () => {
    const { registry } = setup();

    expect(toProtoJson(registry, "/cosmos.gov.v1.MsgVote", { voter: "akash1voter", option: 1, metadata: "", proposalId: "42" })).toEqual({
      proposal_id: "42",
      voter: "akash1voter",
      option: "VOTE_OPTION_YES"
    });
    expect(
      toProtoJson(registry, "/akash.market.v1beta5.MsgCreateLease", {
        bidId: { bseq: 0, dseq: "7", gseq: 1, oseq: 1, owner: "akash1owner", provider: "akash1provider" }
      })
    ).toEqual({ bid_id: { owner: "akash1owner", dseq: "7", gseq: 1, oseq: 1, provider: "akash1provider" } });
    expect(
      toProtoJson(registry, "/cosmos.authz.v1beta1.MsgExec", {
        grantee: "akash1grantee",
        msgs: [{ typeUrl: "/akash.deployment.v1beta4.MsgCloseDeployment", value: "CgA=", decoded: { id: { owner: "akash1owner", dseq: "7" } } }]
      })
    ).toEqual({ grantee: "akash1grantee", msgs: [{ type_url: "/akash.deployment.v1beta4.MsgCloseDeployment", value: "CgA=" }] });
  });

  it("serves a message whose generated type reads camelCase in that type's own form", () => {
    const { registry } = setup();
    const body = {
      id: { dseq: { low: 199208, high: 0, unsigned: true }, $type: "akash.deployment.v1beta3.DeploymentID", owner: "akash1owner" },
      $type: "akash.deployment.v1beta3.MsgDepositDeployment",
      amount: { $type: "cosmos.base.v1beta1.Coin", denom: "uakt", amount: "500000" },
      depositor: "akash1depositor"
    };

    expect(toProtoJson(registry, "/akash.deployment.v1beta3.MsgDepositDeployment", body)).toEqual({
      id: { owner: "akash1owner", dseq: "199208" },
      amount: { denom: "uakt", amount: "500000" },
      depositor: "akash1depositor"
    });
  });

  it("serves a body holding an enum value the installed types do not know as stored", () => {
    const { registry } = setup();
    const voteWithNewOption = { voter: "akash1voter", option: 99, metadata: "", proposalId: "42" };
    const weightedVoteWithNewOption = {
      voter: "akash1voter",
      options: [
        { option: 1, weight: "0.5" },
        { option: 99, weight: "0.5" }
      ],
      metadata: "",
      proposalId: "42"
    };

    expect(toProtoJson(registry, "/cosmos.gov.v1.MsgVote", voteWithNewOption)).toBe(voteWithNewOption);
    expect(toProtoJson(registry, "/cosmos.gov.v1.MsgVoteWeighted", weightedVoteWithNewOption)).toBe(weightedVoteWithNewOption);
  });

  it("keeps the proto form of a body whose own text is the placeholder generated types use for an unknown enum", () => {
    const { registry } = setup();

    expect(
      toProtoJson(registry, "/cosmos.gov.v1.MsgVote", { title: null, voter: "akash1voter", option: 1, metadata: "UNRECOGNIZED", proposalId: "42" })
    ).toEqual({
      proposal_id: "42",
      voter: "akash1voter",
      option: "VOTE_OPTION_YES",
      metadata: "UNRECOGNIZED"
    });
  });

  it("serves a missing body as null and the body of an unregistered type as stored", () => {
    const { registry } = setup();

    expect(toProtoJson(registry, "/cosmos.bank.v1beta1.MsgSend", null)).toBeNull();
    expect(toProtoJson(registry, "/cosmos.bank.v1beta1.MsgSend", undefined)).toBeNull();
    expect(toProtoJson(registry, "/example.unknown.v1.MsgUnknown", { fromAddress: "akash1from" })).toEqual({ fromAddress: "akash1from" });
  });

  it("serves a body its type cannot rebuild, or whose type has no JSON form, as stored", () => {
    const body = { fromAddress: "akash1from" };
    const failing = mock<Registry>();
    failing.lookupType.mockReturnValue(
      Object.assign(mock<TsProtoGeneratedType>(), {
        fromJSON: () => {
          throw new Error("unreadable");
        },
        toJSON: () => ({})
      })
    );
    const binaryOnly = mock<Registry>();
    binaryOnly.lookupType.mockReturnValue({ encode: vi.fn(), decode: vi.fn(), fromPartial: vi.fn() });

    expect(toProtoJson(failing, "/custom.Msg", body)).toBe(body);
    expect(toProtoJson(binaryOnly, "/custom.Msg", body)).toBe(body);
  });

  function setup() {
    return { registry: new Registry(registeredProtoTypes) };
  }
});
