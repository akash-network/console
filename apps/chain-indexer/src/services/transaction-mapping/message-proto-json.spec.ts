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

  it("serves a stored duration as the seconds text the chain's own JSON uses", () => {
    const { registry } = setup();
    const bid = {
      id: {
        bseq: 0,
        dseq: "1797517008970",
        gseq: 1,
        oseq: 1,
        owner: "akash1e3czp359a4df4rqptpq3f4wxckmh7zjqnvrawv",
        provider: "akash16yr3wxt97ae045a06kr3ycde9srcgpg8syjxxm"
      },
      price: { denom: "uact", amount: "6.68574" },
      resourcesOffer: [],
      reclamationWindow: { nanos: 0, seconds: "86400" }
    };
    const deployment = {
      id: { dseq: "1796978201328", owner: "akash1gfyw985dvxpyulhhrmf758fzfavfp949t584qc" },
      hash: "ZWVtkWS12X96SF36jecplwENK4Ph6rZ9zD3oJGc/9YU=",
      groups: [],
      reclamation: { minWindow: { nanos: 0, seconds: "3600" } }
    };

    expect(toProtoJson(registry, "/akash.market.v1beta5.MsgCreateBid", bid)).toEqual({
      id: {
        owner: "akash1e3czp359a4df4rqptpq3f4wxckmh7zjqnvrawv",
        dseq: "1797517008970",
        gseq: 1,
        oseq: 1,
        provider: "akash16yr3wxt97ae045a06kr3ycde9srcgpg8syjxxm"
      },
      price: { denom: "uact", amount: "6.68574" },
      reclamation_window: "86400s"
    });
    expect(toProtoJson(registry, "/akash.deployment.v1beta4.MsgCreateDeployment", deployment)).toEqual({
      id: { owner: "akash1gfyw985dvxpyulhhrmf758fzfavfp949t584qc", dseq: "1796978201328" },
      hash: "ZWVtkWS12X96SF36jecplwENK4Ph6rZ9zD3oJGc/9YU=",
      reclamation: { min_window: "3600s" }
    });
  });

  it("keeps the fraction and the sign of a stored duration", () => {
    const { registry } = setup();
    const bidWithWindow = (reclamationWindow: { seconds: string; nanos: number }) =>
      toProtoJson(registry, "/akash.market.v1beta5.MsgCreateBid", { resourcesOffer: [], reclamationWindow });

    expect(bidWithWindow({ seconds: "1", nanos: 500000000 })).toEqual({ reclamation_window: "1.500s" });
    expect(bidWithWindow({ seconds: "2", nanos: 5000 })).toEqual({ reclamation_window: "2.000005s" });
    expect(bidWithWindow({ seconds: "-3", nanos: -250000000 })).toEqual({ reclamation_window: "-3.250s" });
    expect(bidWithWindow({ seconds: "0", nanos: -250000000 })).toEqual({ reclamation_window: "-0.250s" });
    expect(bidWithWindow({ seconds: "-4", nanos: 0 })).toEqual({ reclamation_window: "-4s" });
  });

  it("leaves a duration as stored for a type that reads the stored form", () => {
    const readsStoredForm = mock<Registry>();
    const fromJSON = vi.fn((json: unknown) => json);
    readsStoredForm.lookupType.mockReturnValue(Object.assign(mock<TsProtoGeneratedType>(), { fromJSON, toJSON: (message: unknown) => message }));

    const served = toProtoJson(readsStoredForm, "/custom.Msg", { window: { seconds: "60", nanos: 0 } });

    expect(served).toEqual({ window: { seconds: "60", nanos: 0 } });
    expect(fromJSON).toHaveBeenCalledTimes(1);
  });

  it("rewrites only an object holding exactly a duration's seconds and nanos", () => {
    const readsTextOnly = mock<Registry>();
    const rejectsStoredDurations = (json: unknown) => {
      if (JSON.stringify(json).includes('"nanos"')) {
        throw new TypeError("Duration JSON must be a seconds string");
      }
      return json;
    };
    readsTextOnly.lookupType.mockReturnValue(
      Object.assign(mock<TsProtoGeneratedType>(), { fromJSON: rejectsStoredDurations, toJSON: (message: unknown) => message })
    );
    const withExtraField = { windows: [{ seconds: "60", nanos: 0, label: "short" }] };
    const withNumericSeconds = { window: { seconds: 60, nanos: 0 } };
    const withTextNanos = { window: { seconds: "60", nanos: "0" } };

    expect(toProtoJson(readsTextOnly, "/custom.Msg", { windows: [{ seconds: "60", nanos: 0 }], note: null })).toEqual({ windows: ["60s"], note: null });
    expect(toProtoJson(readsTextOnly, "/custom.Msg", withExtraField)).toBe(withExtraField);
    expect(toProtoJson(readsTextOnly, "/custom.Msg", withNumericSeconds)).toBe(withNumericSeconds);
    expect(toProtoJson(readsTextOnly, "/custom.Msg", withTextNanos)).toBe(withTextNanos);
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
