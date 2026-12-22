import { fromHex, toBase64, toUtf8 } from "@cosmjs/encoding";
import type { Proposal } from "cosmjs-types/cosmos/gov/v1/gov";
import { ProposalStatus } from "cosmjs-types/cosmos/gov/v1/gov";
import { QueryProposalsRequest, QueryProposalsResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { MsgExecLegacyContent } from "cosmjs-types/cosmos/gov/v1/tx";
import { describe, expect, it } from "vitest";

import { decodeProposals, encodeProposalsRequest } from "@src/gov/gov-proposal-query";

const GO_ZERO_TIME_SECONDS = -62_135_596_800n;
const TALLY = { yesCount: "900", abstainCount: "50", noCount: "40", noWithVetoCount: "10" };

describe("encodeProposalsRequest", () => {
  it("asks for one page of proposals of every status after the given key", () => {
    const request = QueryProposalsRequest.decode(fromHex(encodeProposalsRequest(new Uint8Array([1, 2]))));

    expect(request.proposalStatus).toBe(ProposalStatus.PROPOSAL_STATUS_UNSPECIFIED);
    expect(request.pagination).toMatchObject({ key: new Uint8Array([1, 2]), limit: 50n, reverse: false, countTotal: false });
  });
});

describe("decodeProposals", () => {
  it.each([
    [ProposalStatus.PROPOSAL_STATUS_PASSED, "passed"],
    [ProposalStatus.PROPOSAL_STATUS_REJECTED, "rejected"],
    [ProposalStatus.PROPOSAL_STATUS_FAILED, "failed"]
  ] as const)("reads the content, times and final tally of a proposal that ended with status %s", (status, storedStatus) => {
    const page = decodeProposals(
      encodeResponse([
        proposal({
          id: 12n,
          status,
          title: "Raise the block size",
          summary: "Why",
          metadata: "ipfs://1",
          expedited: true,
          failedReason: "out of gas",
          messages: [{ typeUrl: "/cosmos.gov.v1.MsgVote", value: toUtf8("body") }],
          totalDeposit: [{ denom: "uakt", amount: "5" }],
          finalTallyResult: TALLY,
          submitTime: { seconds: 1_788_000_000n, nanos: 0 },
          depositEndTime: { seconds: 1_790_000_000n, nanos: 123_456_789 },
          votingStartTime: { seconds: 1_789_000_000n, nanos: 0 },
          votingEndTime: { seconds: 1_789_604_800n, nanos: 0 }
        })
      ])
    );

    expect(page.items).toEqual([
      {
        id: 12,
        status: storedStatus,
        title: "Raise the block size",
        summary: "Why",
        metadata: "ipfs://1",
        expedited: true,
        failedReason: "out of gas",
        messages: [{ typeUrl: "/cosmos.gov.v1.MsgVote", value: toBase64(toUtf8("body")) }],
        totalDeposit: [{ denom: "uakt", amount: "5" }],
        submitTime: new Date(1_788_000_000_000),
        depositEndTime: new Date(1_790_000_000_123),
        votingStartTime: new Date(1_789_000_000_000),
        votingEndTime: new Date(1_789_604_800_000),
        finalTally: { yes: "900", abstain: "50", no: "40", noWithVeto: "10" }
      }
    ]);
  });

  it.each([
    [ProposalStatus.PROPOSAL_STATUS_DEPOSIT_PERIOD, "deposit_period"],
    [ProposalStatus.PROPOSAL_STATUS_VOTING_PERIOD, "voting_period"],
    [ProposalStatus.PROPOSAL_STATUS_UNSPECIFIED, null]
  ])("reads status %s as %s", (status, storedStatus) => {
    expect(decodeProposals(encodeResponse([proposal({ id: 1n, status })])).items[0].status).toBe(storedStatus);
  });

  it("reads empty texts as none", () => {
    expect(decodeProposals(encodeResponse([proposal({ id: 1n })])).items[0]).toMatchObject({ title: null, summary: null, metadata: null, failedReason: null });
  });

  it("unwraps the content of a proposal migrated from v1beta1", () => {
    const content = { typeUrl: "/cosmos.gov.v1beta1.TextProposal", value: toUtf8("content") };
    const value = MsgExecLegacyContent.encode(MsgExecLegacyContent.fromPartial({ content, authority: "akash1gov" })).finish();

    const page = decodeProposals(encodeResponse([proposal({ id: 1n, messages: [{ typeUrl: "/cosmos.gov.v1.MsgExecLegacyContent", value }] })]));

    expect(page.items[0].messages).toEqual({ typeUrl: content.typeUrl, value: toBase64(content.value) });
  });

  it("keeps only the type of a message too large to serve", () => {
    const messages = [262_144, 262_145].map(size => ({ typeUrl: "/cosmwasm.wasm.v1.MsgStoreCode", value: new Uint8Array(size) }));

    const page = decodeProposals(encodeResponse([proposal({ id: 1n, messages })]));

    expect(page.items[0].messages).toEqual([{ typeUrl: messages[0].typeUrl, value: toBase64(messages[0].value) }, { typeUrl: messages[1].typeUrl }]);
  });

  it("leaves the tally of a proposal still in voting null, since the chain holds a zero tally until it ends", () => {
    const page = decodeProposals(
      encodeResponse([
        proposal({
          id: 13n,
          status: ProposalStatus.PROPOSAL_STATUS_VOTING_PERIOD,
          finalTallyResult: { yesCount: "0", abstainCount: "0", noCount: "0", noWithVetoCount: "0" }
        })
      ])
    );

    expect(page.items[0].finalTally).toBeNull();
  });

  it("leaves the tally null when an ended proposal carries none", () => {
    const page = decodeProposals(encodeResponse([proposal({ id: 14n, status: ProposalStatus.PROPOSAL_STATUS_PASSED })]));

    expect(page.items[0].finalTally).toBeNull();
  });

  it("reads Go's zero time and a missing time as no time at all", () => {
    const page = decodeProposals(
      encodeResponse([
        proposal({
          id: 3n,
          status: ProposalStatus.PROPOSAL_STATUS_DEPOSIT_PERIOD,
          depositEndTime: { seconds: 1_790_000_000n, nanos: 0 },
          votingStartTime: { seconds: GO_ZERO_TIME_SECONDS, nanos: 0 },
          votingEndTime: { seconds: 0n, nanos: 0 }
        })
      ])
    );

    expect(page.items[0]).toMatchObject({ depositEndTime: new Date(1_790_000_000_000), votingStartTime: null, votingEndTime: null });
  });

  it("returns the next page key while more proposals follow", () => {
    const page = decodeProposals(encodeResponse([proposal({ id: 1n })], new Uint8Array([9])));

    expect(page.nextKey).toEqual(new Uint8Array([9]));
  });

  it("returns no next page key on the last page", () => {
    const page = decodeProposals(encodeResponse([proposal({ id: 1n })], new Uint8Array()));

    expect(page.nextKey).toBeNull();
  });

  it("reads an empty response as an empty last page", () => {
    expect(decodeProposals(null)).toEqual({ items: [], nextKey: null });
  });
});

function proposal(input: Partial<Proposal> & { id: bigint }): Partial<Proposal> {
  return { status: ProposalStatus.PROPOSAL_STATUS_PASSED, ...input };
}

function encodeResponse(proposals: Partial<Proposal>[], nextKey?: Uint8Array): string {
  return toBase64(
    QueryProposalsResponse.encode(QueryProposalsResponse.fromPartial({ proposals, pagination: nextKey ? { nextKey, total: 0n } : undefined })).finish()
  );
}
