import type { Proposal, ProposalKind, ProposalPage, ProposalStatus } from "@/services/explorer-api/explorer-api.service";

const DAY_MS = 86_400_000;

export const OPEN_PROPOSAL = proposalOf(60, "Fund the community call series", "voting_period", "community_spend");
export const UNTITLED_PROPOSAL = proposalOf(59, null, "passed", "text");
export const DROPPED_PROPOSAL = { ...proposalOf(58, "Airdrop for everyone", "deposit_not_met", "text"), votingStartTime: null, votingEndTime: null };

const OLDER_PROPOSALS = Array.from({ length: 57 }, (_, index) => {
  const id = 57 - index;
  return proposalOf(id, `Mainnet upgrade ${id}`, "passed", "software_upgrade");
});

export const PROPOSALS: Proposal[] = [OPEN_PROPOSAL, UNTITLED_PROPOSAL, DROPPED_PROPOSAL, ...OLDER_PROPOSALS];

const STATUS_COUNTS = { voting_period: 1, deposit_period: 0, passed: 58, rejected: 0, failed: 0, deposit_not_met: 1 };

export function listProposals(searchParams: URLSearchParams): { data: ProposalPage } {
  const status = searchParams.get("status");
  const kind = searchParams.get("kind");
  const before = Number(searchParams.get("before") ?? Infinity);
  const limit = Number(searchParams.get("limit"));
  const matches = PROPOSALS.filter(proposal => (!status || proposal.status === status) && (!kind || proposal.kind === kind) && proposal.id < before);
  const proposals = matches.slice(0, limit);

  return { data: { proposals, statusCounts: STATUS_COUNTS, nextCursor: matches.length > limit ? proposals[proposals.length - 1].id : null } };
}

function proposalOf(id: number, title: string | null, status: ProposalStatus, kind: ProposalKind): Proposal {
  const submittedAt = Date.UTC(2026, 11, 20) - (60 - id) * 7 * DAY_MS;

  return {
    id,
    title,
    status,
    kind,
    proposer: "akash1gp957czryfgyvxwn3tfnyy2f0t9g2p4pgkqfnw",
    submitHeight: 30_000_000 - (60 - id) * 100_000,
    submitTime: new Date(submittedAt).toISOString(),
    depositEndTime: new Date(submittedAt + 14 * DAY_MS).toISOString(),
    votingStartTime: new Date(submittedAt).toISOString(),
    votingEndTime: new Date(submittedAt + 7 * DAY_MS).toISOString(),
    totalDeposit: [{ denom: "uakt", amount: "2000000000" }]
  };
}
