import { fromBase64, toHex } from "@cosmjs/encoding";
import { VoteOption } from "cosmjs-types/cosmos/gov/v1/gov";
import { QueryVotesRequest, QueryVotesResponse } from "cosmjs-types/cosmos/gov/v1/query";

import type { WeightedVoteOption } from "@src/db/schema";
import type { Page } from "@src/staking/staking-query";
import { nextKeyOf, pageRequest } from "@src/staking/staking-query";

/** The chain drops the votes of a proposal as it counts them, so only one still in voting at the asked height has any. */
export const VOTES_PATH = "/cosmos.gov.v1.Query/Votes";

const STORED_OPTIONS: Partial<Record<VoteOption, WeightedVoteOption["option"]>> = {
  [VoteOption.VOTE_OPTION_YES]: "yes",
  [VoteOption.VOTE_OPTION_ABSTAIN]: "abstain",
  [VoteOption.VOTE_OPTION_NO]: "no",
  [VoteOption.VOTE_OPTION_NO_WITH_VETO]: "no_with_veto"
};

export interface ChainVote {
  voter: string;
  options: Array<{ option: WeightedVoteOption["option"] | "unknown"; weight: string }>;
}

export function encodeVotesRequest(proposalId: number, pageKey: Uint8Array): string {
  return toHex(QueryVotesRequest.encode(QueryVotesRequest.fromPartial({ proposalId: BigInt(proposalId), pagination: pageRequest(pageKey) })).finish());
}

export function decodeVotes(value: string | null): Page<ChainVote> {
  const response = QueryVotesResponse.decode(value ? fromBase64(value) : new Uint8Array());
  return {
    items: response.votes.map(({ voter, options }) => ({
      voter,
      options: options.map(({ option, weight }) => ({ option: STORED_OPTIONS[option] ?? "unknown", weight }))
    })),
    nextKey: nextKeyOf(response.pagination?.nextKey)
  };
}
