import type { ProposalVote, ValidatorVote, VoteOption } from "@/services/explorer-api/explorer-api.service";

const VOTER_COUNT = 70;
const WHOLE_VOTE_WEIGHT = "1.000000000000000000";
const SPLIT_VOTE: ProposalVote["options"] = [
  { option: "yes", weight: "0.700000000000000000" },
  { option: "abstain", weight: "0.300000000000000000" }
];

export const VOTE_TX_HASH = "80C51CF0789A9763FE3BF1DF0520937D54FD1790CFBC4DA75361089BCE1D9D91";

const VOTES: ProposalVote[] = Array.from({ length: VOTER_COUNT }, (_, index) => ({
  voter: `akash1voter${String(VOTER_COUNT - index).padStart(3, "0")}${"q".repeat(30)}`,
  ...voteOf(index === 0 ? SPLIT_VOTE : [{ option: index === 1 ? "no" : "yes", weight: WHOLE_VOTE_WEIGHT }], 29_990_000 - index)
}));

export const VALIDATOR_VOTES: ValidatorVote[] = [
  validatorVoteOf("Aurora Validators", "10660054126284", "yes"),
  validatorVoteOf("Borealis", "8208551073834", null),
  validatorVoteOf("Cirrus", "5220000000000", "no_with_veto")
];

export function listVotes(searchParams: URLSearchParams) {
  const option = searchParams.get("option");
  const limit = Number(searchParams.get("limit"));
  const start = Number(searchParams.get("before") ?? 0);
  const matches = VOTES.filter(({ options }) => !option || options.some(choice => choice.option === option));

  return { data: { votes: matches.slice(start, start + limit), nextCursor: matches.length > start + limit ? String(start + limit) : null } };
}

function validatorVoteOf(moniker: string, tokens: string, option: VoteOption | null): ValidatorVote {
  const address = moniker.toLowerCase().replace(" ", "");

  return {
    moniker,
    tokens,
    operatorAddress: `akashvaloper1${address}`,
    accountAddress: `akash1${address}`,
    avatarUrl: null,
    status: "bonded",
    vote: option && voteOf([{ option, weight: WHOLE_VOTE_WEIGHT }], 29_990_000)
  };
}

function voteOf(options: ProposalVote["options"], height: number) {
  return { options, height, datetime: "2026-12-05T16:09:30.000Z", txHash: VOTE_TX_HASH };
}
