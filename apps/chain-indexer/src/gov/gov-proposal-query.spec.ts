import { fromHex, toBase64 } from "@cosmjs/encoding";
import type { Proposal } from "cosmjs-types/cosmos/gov/v1/gov";
import { ProposalStatus } from "cosmjs-types/cosmos/gov/v1/gov";
import { QueryProposalsRequest, QueryProposalsResponse } from "cosmjs-types/cosmos/gov/v1/query";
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
  it.each([ProposalStatus.PROPOSAL_STATUS_PASSED, ProposalStatus.PROPOSAL_STATUS_REJECTED, ProposalStatus.PROPOSAL_STATUS_FAILED])(
    "reads the times and the final tally of a proposal that ended with status %s",
    status => {
      const page = decodeProposals(
        encodeResponse([
          proposal({
            id: 12n,
            status,
            finalTallyResult: TALLY,
            depositEndTime: { seconds: 1_790_000_000n, nanos: 123_456_789 },
            votingStartTime: { seconds: 1_789_000_000n, nanos: 0 },
            votingEndTime: { seconds: 1_789_604_800n, nanos: 0 }
          })
        ])
      );

      expect(page.items).toEqual([
        {
          id: 12,
          depositEndTime: new Date(1_790_000_000_123),
          votingStartTime: new Date(1_789_000_000_000),
          votingEndTime: new Date(1_789_604_800_000),
          finalTally: { yes: "900", abstain: "50", no: "40", noWithVeto: "10" }
        }
      ]);
    }
  );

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
