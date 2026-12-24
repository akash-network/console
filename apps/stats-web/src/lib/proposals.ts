import type { Proposal, ProposalDetail, ProposalKind, ProposalStatus } from "@/services/explorer-api/explorer-api.service";

export const PROPOSAL_STATUS_LABELS: Record<ProposalStatus, string> = {
  voting_period: "Voting",
  deposit_period: "Deposit",
  passed: "Passed",
  rejected: "Rejected",
  failed: "Failed",
  deposit_not_met: "Deposit not met"
};

export const PROPOSAL_KIND_LABELS: Record<ProposalKind, string> = {
  text: "Text",
  community_spend: "Community spend",
  parameter_change: "Parameter change",
  software_upgrade: "Software upgrade",
  ibc_client: "IBC client",
  contract: "Contract",
  other: "Other"
};

export type ProposalFilters = { status?: ProposalStatus; kind?: ProposalKind; before?: number };

export function getFriendlyProposalType(typeUrl: string) {
  return typeUrl.split(".")[typeUrl.split(".").length - 1].split("Proposal")[0];
}

export function isOpenProposal({ status }: Pick<Proposal, "status">) {
  return status === "voting_period" || status === "deposit_period";
}

/** An ended vote is still followed until the index holds its final tally, which it copies from the chain a few minutes later. */
export function isResultPending({ status, finalTally }: Pick<ProposalDetail, "status" | "finalTally">) {
  return isOpenProposal({ status }) || (status !== "deposit_not_met" && finalTally === null);
}

export function proposalTitle({ id, title }: Pick<Proposal, "id" | "title">) {
  return title ?? `Proposal #${id}`;
}

/** When the current phase of the proposal ends or its last one ended; the chain keeps no voting time for a proposal that never got there. */
export function proposalEndTime({ status, votingEndTime, depositEndTime, submitTime }: Proposal) {
  const endTime = status === "deposit_period" ? depositEndTime : votingEndTime ?? depositEndTime ?? submitTime;

  return endTime ? new Date(endTime).getTime() : undefined;
}

export function parseProposalId(id: string) {
  return /^[1-9]\d{0,8}$/.test(id) ? Number(id) : undefined;
}

export function parseProposalFilters(searchParams: Pick<URLSearchParams, "get">): ProposalFilters {
  const status = searchParams.get("status");
  const kind = searchParams.get("kind");
  const before = searchParams.get("before");

  return {
    status: isKeyOf(PROPOSAL_STATUS_LABELS, status) ? status : undefined,
    kind: isKeyOf(PROPOSAL_KIND_LABELS, kind) ? kind : undefined,
    before: before ? parseProposalId(before) : undefined
  };
}

function isKeyOf<T extends string>(labels: Record<T, string>, value: string | null): value is T {
  return value !== null && Object.hasOwn(labels, value);
}
