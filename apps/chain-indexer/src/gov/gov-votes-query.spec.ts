import { fromHex, toBase64 } from "@cosmjs/encoding";
import { VoteOption } from "cosmjs-types/cosmos/gov/v1/gov";
import { QueryVotesRequest, QueryVotesResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { describe, expect, it } from "vitest";

import { decodeVotes, encodeVotesRequest } from "@src/gov/gov-votes-query";

const PAGE_KEY = new Uint8Array([7]);

describe("gov-votes-query", () => {
  it("asks for one page of a proposal's votes", () => {
    expect(QueryVotesRequest.decode(fromHex(encodeVotesRequest(354, PAGE_KEY)))).toMatchObject({ proposalId: 354n, pagination: { key: PAGE_KEY } });
  });

  it("reads each voter's options as they are stored", () => {
    const options = [
      VoteOption.VOTE_OPTION_YES,
      VoteOption.VOTE_OPTION_ABSTAIN,
      VoteOption.VOTE_OPTION_NO,
      VoteOption.VOTE_OPTION_NO_WITH_VETO,
      VoteOption.VOTE_OPTION_UNSPECIFIED
    ].map(option => ({ option, weight: "0.200000000000000000" }));
    const votes = [{ proposalId: 354n, voter: "akash1voter", options }];
    const value = toBase64(QueryVotesResponse.encode(QueryVotesResponse.fromPartial({ votes, pagination: { nextKey: PAGE_KEY } })).finish());

    expect(decodeVotes(value)).toEqual({
      items: [
        {
          voter: "akash1voter",
          options: ["yes", "abstain", "no", "no_with_veto", "unknown"].map(option => ({ option, weight: "0.200000000000000000" }))
        }
      ],
      nextKey: PAGE_KEY
    });
  });

  it("reads an empty answer as no votes", () => {
    expect(decodeVotes(null)).toEqual({ items: [], nextKey: null });
  });
});
