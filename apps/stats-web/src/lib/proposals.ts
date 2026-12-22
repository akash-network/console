import type { ProposalSummary } from "@/types";

const STATUS_LABELS: Record<string, string> = {
  PROPOSAL_STATUS_DEPOSIT_PERIOD: "Deposit",
  PROPOSAL_STATUS_VOTING_PERIOD: "Voting",
  PROPOSAL_STATUS_PASSED: "Passed",
  PROPOSAL_STATUS_REJECTED: "Rejected",
  PROPOSAL_STATUS_FAILED: "Failed"
};

const OPEN_STATUSES = ["PROPOSAL_STATUS_VOTING_PERIOD", "PROPOSAL_STATUS_DEPOSIT_PERIOD"];

export function getFriendlyProposalType(typeUrl: string) {
  return typeUrl.split(".")[typeUrl.split(".").length - 1].split("Proposal")[0];
}

export function proposalStatusLabel(status: string) {
  return STATUS_LABELS[status] ?? "Unknown";
}

export function isOpenProposal({ status }: Pick<ProposalSummary, "status">) {
  return OPEN_STATUSES.includes(status);
}

export function selectOpenThenLatestProposals(proposals: ProposalSummary[], limit: number) {
  const newestFirst = [...proposals].sort((a, b) => b.id - a.id);

  return [...newestFirst.filter(isOpenProposal), ...newestFirst.filter(proposal => !isOpenProposal(proposal))].slice(0, limit);
}
