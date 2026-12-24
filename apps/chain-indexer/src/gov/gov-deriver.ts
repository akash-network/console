import type { FeeCoin, proposalStatus, voteOption, WeightedVoteOption } from "@src/db/schema";
import { sumFeeCoins } from "@src/gov/coin-total";
import { parseCoins } from "@src/pipeline/balance/coin-amount";
import type { DecodedBlock, DecodedEvent, DecodedTransaction } from "@src/pipeline/decoded-block";
import type { ExecutedMessage } from "@src/pipeline/msg-exec";
import { toExecutedMessages } from "@src/pipeline/msg-exec";

export type ProposalStatus = (typeof proposalStatus.enumValues)[number];
type VoteOptionValue = (typeof voteOption.enumValues)[number];

const SUBMIT_PROPOSAL = new Set(["/cosmos.gov.v1.MsgSubmitProposal", "/cosmos.gov.v1beta1.MsgSubmitProposal"]);
const VOTE = new Set(["/cosmos.gov.v1.MsgVote", "/cosmos.gov.v1beta1.MsgVote"]);
const VOTE_WEIGHTED = new Set(["/cosmos.gov.v1.MsgVoteWeighted", "/cosmos.gov.v1beta1.MsgVoteWeighted"]);
const DEPOSIT = new Set(["/cosmos.gov.v1.MsgDeposit", "/cosmos.gov.v1beta1.MsgDeposit"]);

export const VOTE_MESSAGE_TYPES = [...VOTE, ...VOTE_WEIGHTED];

const FULL_WEIGHT = "1.000000000000000000";

/** cosmos `VoteOption` enum → the stored option; the unspecified/unknown value has no vote and is dropped. */
const VOTE_OPTION_BY_NUMBER: Record<number, VoteOptionValue> = { 1: "yes", 2: "abstain", 3: "no", 4: "no_with_veto" };

/** cosmos EndBlock `active_proposal` result → terminal status. */
const STATUS_BY_RESULT: Record<string, ProposalStatus> = { proposal_passed: "passed", proposal_rejected: "rejected", proposal_failed: "failed" };

/** A rejected expedited proposal is converted to a regular one and keeps voting, so this result ends nothing. */
const EXPEDITED_PROPOSAL_REJECTED = "expedited_proposal_rejected";

/** The tx events that mark the block a proposal's voting started in: a submit or a deposit that brought it to the min deposit. */
const VOTING_START_EVENTS = new Set(["submit_proposal", "proposal_deposit"]);

export interface DerivedProposal {
  id: number;
  proposerAddress: string | null;
  title: string | null;
  summary: string | null;
  messages: unknown;
  metadata: string | null;
  submitTime: Date;
  submitHeight: number;
  initialDeposit: FeeCoin[];
}

export interface DerivedVote {
  proposalId: number;
  voterAddress: string;
  options: WeightedVoteOption[];
  height: number;
}

export interface DerivedDeposit {
  proposalId: number;
  depositorAddress: string;
  amount: FeeCoin[];
  height: number;
}

/** A status change. `onlyFromDepositPeriod` promotes a proposal into `voting_period` without regressing a terminal state. */
export interface DerivedStatusUpdate {
  proposalId: number;
  status: ProposalStatus;
  onlyFromDepositPeriod?: boolean;
}

/** The chain stamps `voting_start_time` with the time of the block that activated voting, so the block time is exact. */
export interface DerivedVotingStart {
  proposalId: number;
  votingStartTime: Date;
}

export interface GovChanges {
  proposals: DerivedProposal[];
  votes: DerivedVote[];
  deposits: DerivedDeposit[];
  statusUpdates: DerivedStatusUpdate[];
  votingStarts: DerivedVotingStart[];
}

/**
 * Extracts governance entities from a block's messages and events. Proposal ids come from the `submit_proposal`
 * event (the message never carries the assigned id); terminal status comes from the EndBlock `active_proposal` /
 * `inactive_proposal` events; a vote promotes its proposal into `voting_period` since votes are only cast then, and
 * so does the `voting_period_start` attribute a submit or deposit emits, which also stamps the voting start time.
 * Messages in a failed transaction (`code !== 0`) are skipped, since cosmos rolls back all of its state changes
 * and the vote/deposit paths read the message body directly rather than correlating against an emitted event.
 * A message sent through authz counts as if its granter had sent it. A submit whose decoded body is null (oversized or undecodable) still records a stub row from the event so
 * later votes and deposits are not orphaned.
 */
export function deriveGovChanges(block: DecodedBlock): GovChanges {
  const changes: GovChanges = { proposals: [], votes: [], deposits: [], statusUpdates: [], votingStarts: [] };

  for (const tx of block.transactions) {
    if (tx.code !== 0) {
      continue;
    }
    const consumedSubmitEvents = new Set<DecodedEvent>();
    for (const message of tx.messages) {
      for (const executed of toExecutedMessages(message)) {
        addMessage(changes, { index: message.index, ...executed }, tx, block, consumedSubmitEvents);
      }
    }
    addUnclaimedProposals(changes, tx, block);
    addVotingStarts(changes, tx, block);
  }

  for (const event of block.blockEvents) {
    addBlockEvent(changes, event);
  }

  changes.deposits = aggregateDeposits(changes.deposits);

  return changes;
}

/**
 * Collapses a depositor's deposits to the same proposal within one block into a single summed row. The block is
 * the finest timestamp a deposit carries, and the `(proposal, depositor, height)` key can hold only one row, so
 * a proposer's initial deposit landing in the same block as a separate `MsgDeposit` is kept as their combined
 * total rather than silently dropped on insert.
 */
function aggregateDeposits(deposits: DerivedDeposit[]): DerivedDeposit[] {
  const byKey = new Map<string, DerivedDeposit>();
  for (const deposit of deposits) {
    const key = `${deposit.proposalId}:${deposit.depositorAddress}:${deposit.height}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.amount = sumFeeCoins([...existing.amount, ...deposit.amount]);
    } else {
      byKey.set(key, { ...deposit, amount: sumFeeCoins(deposit.amount) });
    }
  }
  return [...byKey.values()];
}

interface SentMessage extends ExecutedMessage {
  index: number;
}

function addMessage(changes: GovChanges, message: SentMessage, tx: DecodedTransaction, block: DecodedBlock, consumedSubmitEvents: Set<DecodedEvent>): void {
  if (SUBMIT_PROPOSAL.has(message.typeUrl)) {
    addProposal(changes, message, tx, block, consumedSubmitEvents);
    return;
  }

  const body = asRecord(message.body);
  if (!body) {
    return;
  }

  if (VOTE.has(message.typeUrl)) {
    const option = mapOption(asNumber(body.option));
    addVote(changes, body, option ? [{ option, weight: FULL_WEIGHT }] : [], block.height);
  } else if (VOTE_WEIGHTED.has(message.typeUrl)) {
    addVote(changes, body, mapWeightedOptions(body.options), block.height);
  } else if (DEPOSIT.has(message.typeUrl)) {
    addDeposit(changes, asProposalId(body.proposalId), asString(body.depositor), asCoins(body.amount), block.height);
  }
}

/** Every address the rows of these changes refer to; a vote or deposit sent through authz names an account that signed nothing. */
export function collectGovAddresses(blocks: GovChanges[]): Set<string> {
  return new Set(
    blocks.flatMap(({ proposals, votes, deposits }) => [
      ...proposals.flatMap(({ proposerAddress }) => proposerAddress ?? []),
      ...votes.map(({ voterAddress }) => voterAddress),
      ...deposits.map(({ depositorAddress }) => depositorAddress)
    ])
  );
}

function addProposal(changes: GovChanges, message: SentMessage, tx: DecodedTransaction, block: DecodedBlock, consumedSubmitEvents: Set<DecodedEvent>): void {
  const body = asRecord(message.body);
  const id = proposalIdFromEvent(tx, message, consumedSubmitEvents);
  if (id === null) {
    return;
  }

  if (!body) {
    addStubProposal(changes, id, tx, block, tx.signerAddresses[0] ?? null);
    return;
  }

  const proposer = asString(body.proposer);
  const initialDeposit = asCoins(body.initialDeposit);

  changes.proposals.push({
    id,
    proposerAddress: proposer,
    title: asString(body.title),
    summary: asString(body.summary),
    messages: body.messages ?? body.content ?? null,
    metadata: asString(body.metadata),
    submitTime: block.datetime,
    submitHeight: block.height,
    initialDeposit
  });

  if (proposer && initialDeposit.length > 0) {
    addDeposit(changes, id, proposer, initialDeposit, block.height);
  }
}

/** The chain states the initial deposit in the first deposit event of the proposal, so it is not lost with a message that could not be decoded. */
function addStubProposal(changes: GovChanges, id: number, tx: DecodedTransaction, block: DecodedBlock, signer: string | null): void {
  const attributes = tx.events.find(event => event.type === "proposal_deposit" && asProposalId(event.attributes.proposal_id) === id)?.attributes;
  const proposer = attributes?.depositor || signer;
  const initialDeposit = parseCoins(attributes?.amount ?? "").map(({ denom, amount }) => ({ denom, amount: amount.toString() }));

  changes.proposals.push({
    id,
    proposerAddress: proposer,
    title: null,
    summary: null,
    messages: null,
    metadata: null,
    submitTime: block.datetime,
    submitHeight: block.height,
    initialDeposit
  });

  if (proposer) addDeposit(changes, id, proposer, initialDeposit, block.height);
}

/** Keeps a stub for a proposal submitted through authz whose message could not be told apart or decoded; the `gov-proposals` job fills in its content. */
function addUnclaimedProposals(changes: GovChanges, tx: DecodedTransaction, block: DecodedBlock): void {
  const knownIds = new Set(changes.proposals.map(({ id }) => id));

  for (const event of tx.events) {
    const id = event.type === "submit_proposal" ? asProposalId(event.attributes.proposal_id) : null;
    if (id === null || knownIds.has(id)) {
      continue;
    }
    knownIds.add(id);
    addStubProposal(changes, id, tx, block, null);
  }
}

/**
 * Reads the events rather than the messages, so a submit or deposit wrapped in an authz `MsgExec` starts voting too.
 * Early mainnet emits `voting_period_start` on an event of its own, so every event of the type is scanned.
 */
function addVotingStarts(changes: GovChanges, tx: DecodedTransaction, block: DecodedBlock): void {
  for (const event of tx.events) {
    const proposalId = VOTING_START_EVENTS.has(event.type) ? asProposalId(event.attributes.voting_period_start) : null;
    if (proposalId === null) {
      continue;
    }
    changes.votingStarts.push({ proposalId, votingStartTime: block.datetime });
    changes.statusUpdates.push({ proposalId, status: "voting_period", onlyFromDepositPeriod: true });
  }
}

function addVote(changes: GovChanges, body: Record<string, unknown>, options: WeightedVoteOption[], height: number): void {
  const proposalId = asProposalId(body.proposalId);
  const voter = asString(body.voter);
  if (proposalId === null || !voter || options.length === 0) {
    return;
  }

  changes.votes.push({ proposalId, voterAddress: voter, options, height });
  changes.statusUpdates.push({ proposalId, status: "voting_period", onlyFromDepositPeriod: true });
}

function addDeposit(changes: GovChanges, proposalId: number | null, depositor: string | null, amount: FeeCoin[], height: number): void {
  if (proposalId === null || !depositor || amount.length === 0) {
    return;
  }
  changes.deposits.push({ proposalId, depositorAddress: depositor, amount, height });
}

function addBlockEvent(changes: GovChanges, event: DecodedEvent): void {
  const proposalId = asProposalId(event.attributes.proposal_id);
  if (proposalId === null) {
    return;
  }

  if (event.type === "active_proposal") {
    if (event.attributes.proposal_result === EXPEDITED_PROPOSAL_REJECTED) {
      return;
    }
    changes.statusUpdates.push({ proposalId, status: STATUS_BY_RESULT[event.attributes.proposal_result] ?? "failed" });
  } else if (event.type === "inactive_proposal") {
    changes.statusUpdates.push({ proposalId, status: "failed" });
  }
}

/**
 * The `submit_proposal` event carries the assigned id, linked by `msg_index`. Older cosmos (mainnet
 * genesis-era) emits two events with no index — one with `proposal_id`, one with `proposal_type` /
 * `voting_period_start` — so fall back to the next unused event that actually has an id. Submits sent through one
 * `MsgExec` share its index, so only the event that names their own position is theirs.
 */
function proposalIdFromEvent(tx: DecodedTransaction, { index, execPath }: SentMessage, consumedSubmitEvents: Set<DecodedEvent>): number | null {
  const events = tx.events.filter(event => event.type === "submit_proposal" && asProposalId(event.attributes.proposal_id) !== null);
  const eventsOfMessage = events.filter(event => event.msgIndex === index);
  const matched =
    execPath.length === 0
      ? eventsOfMessage[0] ?? events.find(event => !consumedSubmitEvents.has(event))
      : eventsOfMessage.find(event => execPath.length === 1 && event.attributes.authz_msg_index === String(execPath[0]));
  if (!matched) {
    return null;
  }

  consumedSubmitEvents.add(matched);
  return asProposalId(matched.attributes.proposal_id);
}

function mapOption(option: number | null): VoteOptionValue | null {
  return option === null ? null : VOTE_OPTION_BY_NUMBER[option] ?? null;
}

function mapWeightedOptions(raw: unknown): WeightedVoteOption[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map(entry => {
      const record = asRecord(entry);
      const option = record ? mapOption(asNumber(record.option)) : null;
      return option ? { option, weight: asString(record?.weight) ?? FULL_WEIGHT } : null;
    })
    .filter((entry): entry is WeightedVoteOption => entry !== null);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && value.length > 0) {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function asProposalId(value: unknown): number | null {
  const parsed = asNumber(value);
  return parsed !== null && Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function asCoins(value: unknown): FeeCoin[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(entry => {
      const record = asRecord(entry);
      const denom = asString(record?.denom);
      const amount = asString(record?.amount);
      return denom && amount ? { denom, amount } : null;
    })
    .filter((coin): coin is FeeCoin => coin !== null);
}
