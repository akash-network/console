import { and, count, desc, eq, lt, lte, ne, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { voteOption } from "@src/db/schema";
import { Accounts, BalanceChanges, Blocks, ProposalDeposits, Proposals, ProposalVotes } from "@src/db/schema";
import { AKASH_ADDRESS_PREFIX } from "@src/genesis/genesis-address";
import { tallyRulesOf } from "@src/gov/gov-params";
import { readProposalContent } from "@src/gov/proposal-content";
import type {
  ListProposalDepositsResponse,
  ListProposalsResponse,
  ListProposalVotesResponse,
  ProposalDetail,
  ProposalKind,
  ProposalStatus,
  ProposalSummary
} from "@src/http-schemas/proposals.schema";
import { deriveModuleAddress } from "@src/pipeline/balance/module-address-registry";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { Registry } from "@src/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import type { NetworkInfoSnapshot } from "@src/services/network-info/network-info.repository";
import { NetworkInfoRepository } from "@src/services/network-info/network-info.repository";

export interface ProposalsPage {
  status?: ProposalStatus;
  kind?: ProposalKind;
  limit: number;
  before?: number;
}

export interface ProposalVotesPage {
  limit: number;
  before?: string;
}

type ProposalRow = typeof Proposals.$inferSelect;
type ListedProposal = { proposal: ProposalRow; proposer: string | null; status: ProposalStatus; kind: ProposalKind };
type VoteOption = (typeof voteOption.enumValues)[number];

/** The chain deletes a proposal whose deposit ran out before voting, while `failed` on the chain means a passed proposal that could not be executed. */
const PROPOSAL_STATUS = sql<ProposalStatus>`CASE
  WHEN ${Proposals.status} = 'failed' AND ${Proposals.votingStartTime} IS NULL
    AND NOT EXISTS (SELECT 1 FROM ${ProposalVotes} WHERE ${ProposalVotes.proposalId} = ${Proposals.id})
  THEN 'deposit_not_met' ELSE ${Proposals.status}::text END`;

const FIRST_MESSAGE_TYPE = sql`COALESCE(${Proposals.messages}->0->>'typeUrl', ${Proposals.messages}->>'typeUrl')`;

const PROPOSAL_KIND = sql<ProposalKind>`CASE
  WHEN ${Proposals.messages} IS NULL THEN 'other'
  WHEN ${FIRST_MESSAGE_TYPE} IS NULL OR ${FIRST_MESSAGE_TYPE} LIKE '%.TextProposal' THEN 'text'
  WHEN ${FIRST_MESSAGE_TYPE} LIKE '%CommunityPoolSpend%' THEN 'community_spend'
  WHEN ${FIRST_MESSAGE_TYPE} LIKE '%.ParameterChangeProposal' OR ${FIRST_MESSAGE_TYPE} LIKE '%.MsgUpdateParams' THEN 'parameter_change'
  WHEN ${FIRST_MESSAGE_TYPE} LIKE '%SoftwareUpgrade%' THEN 'software_upgrade'
  WHEN ${FIRST_MESSAGE_TYPE} LIKE '/ibc.%' THEN 'ibc_client'
  WHEN ${FIRST_MESSAGE_TYPE} LIKE '/cosmwasm.%' THEN 'contract'
  ELSE 'other' END`;

const LISTED_PROPOSAL_COLUMNS = { proposal: Proposals, proposer: Accounts.address, status: PROPOSAL_STATUS, kind: PROPOSAL_KIND };

const BOND_DENOM = "uakt";
const BONDED_POOL_ADDRESS = deriveModuleAddress("bonded_tokens_pool", AKASH_ADDRESS_PREFIX);

const NO_PROPOSALS: Record<ProposalStatus, number> = { deposit_period: 0, voting_period: 0, passed: 0, rejected: 0, failed: 0, deposit_not_met: 0 };

/**
 * Read side of the gov tables. Proposals are a few hundred rows read newest first by key; a proposal's votes are one range of
 * the `(proposal_id, voter_account_id)` key, counted per option and paged by the height of each voter's latest vote.
 */
@singleton()
export class ProposalQueryService {
  readonly #db: ChainDatabase;
  readonly #registry: Registry;
  readonly #networkInfo: NetworkInfoRepository;

  constructor(
    @inject(CHAIN_DB) db: ChainDatabase,
    @inject(TYPE_REGISTRY) registry: Registry,
    @inject(NetworkInfoRepository) networkInfo: NetworkInfoRepository
  ) {
    this.#db = db;
    this.#registry = registry;
    this.#networkInfo = networkInfo;
  }

  async list({ status, kind, limit, before }: ProposalsPage): Promise<ListProposalsResponse["data"]> {
    const [rows, statusCounts] = await Promise.all([
      this.#db
        .select(LISTED_PROPOSAL_COLUMNS)
        .from(Proposals)
        .leftJoin(Accounts, eq(Accounts.id, Proposals.proposerAccountId))
        .where(
          and(
            status === undefined ? undefined : eq(PROPOSAL_STATUS, status),
            kind === undefined ? undefined : eq(PROPOSAL_KIND, kind),
            before === undefined ? undefined : lt(Proposals.id, before)
          )
        )
        .orderBy(desc(Proposals.id))
        .limit(limit + 1),
      this.#countByStatus()
    ]);
    const page = rows.slice(0, limit);

    return {
      proposals: page.map(row => toProposalSummary(row, row.proposal.title ?? readProposalContent(row.proposal.messages, this.#registry).title)),
      statusCounts,
      nextCursor: rows.length > limit ? page[page.length - 1].proposal.id : null
    };
  }

  async getById(id: number): Promise<ProposalDetail | null> {
    const [row] = await this.#db
      .select(LISTED_PROPOSAL_COLUMNS)
      .from(Proposals)
      .leftJoin(Accounts, eq(Accounts.id, Proposals.proposerAccountId))
      .where(eq(Proposals.id, id));
    if (!row) {
      return null;
    }

    const { proposal } = row;
    const content = readProposalContent(proposal.messages, this.#registry);
    const [votes, networkInfo] = await Promise.all([this.#countVotes(id), this.#networkInfo.findLatest()]);
    return {
      ...toProposalSummary(row, proposal.title ?? content.title),
      summary: proposal.summary ?? content.summary,
      metadata: proposal.metadata,
      messages: content.messages,
      finalTally: toFinalTally(proposal),
      expedited: proposal.expedited,
      failedReason: proposal.failedReason,
      bondedTokens: await this.#getBondedTokens(proposal, networkInfo),
      tallyRules: networkInfo && tallyRulesOf(networkInfo.params, proposal.expedited ?? false),
      votes
    };
  }

  async #getBondedTokens(proposal: ProposalRow, networkInfo: NetworkInfoSnapshot | null): Promise<string | null> {
    if (proposal.status === "voting_period") return networkInfo?.bondedTokens ?? null;
    if (proposal.finalTallyYes === null || !proposal.votingEndTime) return null;

    return this.#getBondedTokensAt(proposal.votingEndTime);
  }

  /** The bonded stake is the balance of the pool that holds it, whose genesis entry is too old to use for any vote. */
  async #getBondedTokensAt(time: Date): Promise<string | null> {
    const lastBlock = this.#db.select({ height: Blocks.height }).from(Blocks).where(lte(Blocks.datetime, time)).orderBy(desc(Blocks.datetime)).limit(1);
    const pool = this.#db.select({ id: Accounts.id }).from(Accounts).where(eq(Accounts.address, BONDED_POOL_ADDRESS));
    const [change] = await this.#db
      .select({ balance: BalanceChanges.balanceAfter })
      .from(BalanceChanges)
      .where(
        and(
          eq(BalanceChanges.accountId, sql`(${pool})`),
          eq(BalanceChanges.denom, BOND_DENOM),
          lte(BalanceChanges.height, sql`(${lastBlock})`),
          ne(BalanceChanges.reason, "genesis")
        )
      )
      .orderBy(desc(BalanceChanges.height), desc(BalanceChanges.eventIndex))
      .limit(1);

    return change?.balance ?? null;
  }

  /** Null when no proposal has that id, so an unknown proposal is told apart from one nobody voted on. */
  async listVotes(proposalId: number, { limit, before }: ProposalVotesPage): Promise<ListProposalVotesResponse["data"] | null> {
    const [proposal] = await this.#db.select({ id: Proposals.id }).from(Proposals).where(eq(Proposals.id, proposalId));
    if (!proposal) {
      return null;
    }

    const cursor = before?.split("-").map(Number);
    const rows = await this.#db
      .select({ voter: Accounts.address, voterAccountId: ProposalVotes.voterAccountId, options: ProposalVotes.options, height: ProposalVotes.height })
      .from(ProposalVotes)
      .innerJoin(Accounts, eq(Accounts.id, ProposalVotes.voterAccountId))
      .where(
        and(
          eq(ProposalVotes.proposalId, proposalId),
          cursor === undefined ? undefined : sql`(${ProposalVotes.height}, ${ProposalVotes.voterAccountId}) < (${cursor[0]}, ${cursor[1]})`
        )
      )
      .orderBy(desc(ProposalVotes.height), desc(ProposalVotes.voterAccountId))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      votes: page.map(row => ({ voter: row.voter, options: row.options, height: row.height })),
      nextCursor: rows.length > limit ? `${last.height}-${last.voterAccountId}` : null
    };
  }

  /** Null when no proposal has that id; deposits are one range of the `(proposal_id, depositor_account_id, height)` key, ordered newest first. */
  async listDeposits(proposalId: number, { limit, before }: ProposalVotesPage): Promise<ListProposalDepositsResponse["data"] | null> {
    const [proposal] = await this.#db.select({ id: Proposals.id }).from(Proposals).where(eq(Proposals.id, proposalId));
    if (!proposal) {
      return null;
    }

    const cursor = before?.split("-").map(Number);
    const rows = await this.#db
      .select({
        depositor: Accounts.address,
        depositorAccountId: ProposalDeposits.depositorAccountId,
        amount: ProposalDeposits.amount,
        height: ProposalDeposits.height,
        datetime: Blocks.datetime
      })
      .from(ProposalDeposits)
      .innerJoin(Accounts, eq(Accounts.id, ProposalDeposits.depositorAccountId))
      .leftJoin(Blocks, eq(Blocks.height, ProposalDeposits.height))
      .where(
        and(
          eq(ProposalDeposits.proposalId, proposalId),
          cursor === undefined ? undefined : sql`(${ProposalDeposits.height}, ${ProposalDeposits.depositorAccountId}) < (${cursor[0]}, ${cursor[1]})`
        )
      )
      .orderBy(desc(ProposalDeposits.height), desc(ProposalDeposits.depositorAccountId))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      deposits: page.map(row => ({ depositor: row.depositor, amount: row.amount, height: row.height, datetime: row.datetime?.toISOString() ?? null })),
      nextCursor: rows.length > limit ? `${last.height}-${last.depositorAccountId}` : null
    };
  }

  async #countByStatus(): Promise<Record<ProposalStatus, number>> {
    const rows = await this.#db.select({ status: PROPOSAL_STATUS, count: count() }).from(Proposals).groupBy(PROPOSAL_STATUS);
    return { ...NO_PROPOSALS, ...Object.fromEntries(rows.map(row => [row.status, row.count])) };
  }

  async #countVotes(proposalId: number): Promise<ProposalDetail["votes"]> {
    const [counts] = await this.#db
      .select({
        total: sql<number>`count(*)::integer`,
        yes: countVotersChoosing("yes"),
        abstain: countVotersChoosing("abstain"),
        no: countVotersChoosing("no"),
        noWithVeto: countVotersChoosing("no_with_veto")
      })
      .from(ProposalVotes)
      .where(eq(ProposalVotes.proposalId, proposalId));
    return counts;
  }
}

function countVotersChoosing(option: VoteOption) {
  return sql<number>`(count(*) FILTER (WHERE ${ProposalVotes.options} @> ${JSON.stringify([{ option }])}::jsonb))::integer`;
}

function toProposalSummary({ proposal, proposer, status, kind }: ListedProposal, title: string | null): ProposalSummary {
  return {
    id: proposal.id,
    title,
    kind,
    status,
    proposer,
    submitHeight: proposal.submitHeight,
    submitTime: proposal.submitTime?.toISOString() ?? null,
    depositEndTime: proposal.depositEndTime?.toISOString() ?? null,
    votingStartTime: proposal.votingStartTime?.toISOString() ?? null,
    votingEndTime: proposal.votingEndTime?.toISOString() ?? null,
    totalDeposit: proposal.totalDeposit ?? []
  };
}

function toFinalTally(proposal: ProposalRow): ProposalDetail["finalTally"] {
  const { finalTallyYes: yes, finalTallyAbstain: abstain, finalTallyNo: no, finalTallyNoWithVeto: noWithVeto } = proposal;
  return yes === null || abstain === null || no === null || noWithVeto === null ? null : { yes, abstain, no, noWithVeto };
}
