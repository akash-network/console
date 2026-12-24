import { fromBase64, toBase64, toHex } from "@cosmjs/encoding";
import type { Proposal } from "cosmjs-types/cosmos/gov/v1/gov";
import { ProposalStatus } from "cosmjs-types/cosmos/gov/v1/gov";
import { QueryProposalsRequest, QueryProposalsResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { MsgExecLegacyContent } from "cosmjs-types/cosmos/gov/v1/tx";
import type { Any } from "cosmjs-types/google/protobuf/any";
import type { Timestamp } from "cosmjs-types/google/protobuf/timestamp";

import type { FeeCoin } from "@src/db/schema";
import type { ProposalStatus as StoredProposalStatus } from "@src/gov/gov-deriver";
import type { EncodedMessage } from "@src/gov/proposal-content";
import { LEGACY_CONTENT_TYPE_URL, MAX_CONTENT_BYTES } from "@src/gov/proposal-content";
import type { Page } from "@src/staking/staking-query";

/** gov v1 serves every proposal still in state, including the ones submitted under v1beta1, which the SDK migrated with their times and tallies. */
export const PROPOSALS_PATH = "/cosmos.gov.v1.Query/Proposals";

/** Kept small because a proposal carries its messages, and a code upload proposal holds a whole wasm binary. */
const PAGE_LIMIT = 50n;

const ENDED_STATUSES = new Set([ProposalStatus.PROPOSAL_STATUS_PASSED, ProposalStatus.PROPOSAL_STATUS_REJECTED, ProposalStatus.PROPOSAL_STATUS_FAILED]);

const STORED_STATUSES: Partial<Record<ProposalStatus, StoredProposalStatus>> = {
  [ProposalStatus.PROPOSAL_STATUS_DEPOSIT_PERIOD]: "deposit_period",
  [ProposalStatus.PROPOSAL_STATUS_VOTING_PERIOD]: "voting_period",
  [ProposalStatus.PROPOSAL_STATUS_PASSED]: "passed",
  [ProposalStatus.PROPOSAL_STATUS_REJECTED]: "rejected",
  [ProposalStatus.PROPOSAL_STATUS_FAILED]: "failed"
};

export interface ProposalTally {
  yes: string;
  abstain: string;
  no: string;
  noWithVeto: string;
}

/** A proposal as the chain holds it; `finalTally` is null until voting ended, since the chain keeps a zero tally until then. */
export interface ChainProposal {
  id: number;
  status: StoredProposalStatus | null;
  title: string | null;
  summary: string | null;
  metadata: string | null;
  expedited: boolean;
  failedReason: string | null;
  messages: EncodedMessage | EncodedMessage[];
  totalDeposit: FeeCoin[];
  submitTime: Date | null;
  depositEndTime: Date | null;
  votingStartTime: Date | null;
  votingEndTime: Date | null;
  finalTally: ProposalTally | null;
}

export function encodeProposalsRequest(pageKey: Uint8Array): string {
  return toHex(
    QueryProposalsRequest.encode(
      QueryProposalsRequest.fromPartial({
        proposalStatus: ProposalStatus.PROPOSAL_STATUS_UNSPECIFIED,
        pagination: { key: pageKey, offset: 0n, limit: PAGE_LIMIT, countTotal: false, reverse: false }
      })
    ).finish()
  );
}

export function decodeProposals(value: string | null): Page<ChainProposal> {
  const response = QueryProposalsResponse.decode(value ? fromBase64(value) : new Uint8Array());
  const nextKey = response.pagination?.nextKey;
  return {
    items: response.proposals.map(toChainProposal),
    nextKey: nextKey && nextKey.length > 0 ? nextKey : null
  };
}

function toChainProposal(proposal: Proposal): ChainProposal {
  const tally = proposal.finalTallyResult;
  return {
    id: Number(proposal.id),
    status: STORED_STATUSES[proposal.status] ?? null,
    title: proposal.title || null,
    summary: proposal.summary || null,
    metadata: proposal.metadata || null,
    expedited: proposal.expedited,
    failedReason: proposal.failedReason || null,
    messages: toStoredMessages(proposal.messages),
    totalDeposit: proposal.totalDeposit.map(({ denom, amount }) => ({ denom, amount })),
    submitTime: toDateOrNull(proposal.submitTime),
    depositEndTime: toDateOrNull(proposal.depositEndTime),
    votingStartTime: toDateOrNull(proposal.votingStartTime),
    votingEndTime: toDateOrNull(proposal.votingEndTime),
    finalTally:
      tally && ENDED_STATUSES.has(proposal.status)
        ? { yes: tally.yesCount, abstain: tally.abstainCount, no: tally.noCount, noWithVeto: tally.noWithVetoCount }
        : null
  };
}

/** The gov handler stores the content of a v1beta1 proposal bare, while the chain has since wrapped it in a message. */
function toStoredMessages(messages: Any[]): EncodedMessage | EncodedMessage[] {
  const [first] = messages;
  const legacyContent = first?.typeUrl === LEGACY_CONTENT_TYPE_URL ? MsgExecLegacyContent.decode(first.value).content : undefined;

  return legacyContent ? toEncodedMessage(legacyContent) : messages.map(toEncodedMessage);
}

function toEncodedMessage({ typeUrl, value }: Any): EncodedMessage {
  return value.length > MAX_CONTENT_BYTES ? { typeUrl } : { typeUrl, value: toBase64(value) };
}

/** A proposal migrated from v1beta1 keeps Go's zero time (year 1) for a voting period that never started. */
function toDateOrNull(timestamp: Timestamp | undefined): Date | null {
  return timestamp && timestamp.seconds > 0n ? new Date(Number(timestamp.seconds) * 1000 + Math.floor(timestamp.nanos / 1_000_000)) : null;
}
