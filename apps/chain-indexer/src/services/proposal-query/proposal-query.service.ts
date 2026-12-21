import { and, desc, eq, lt, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { voteOption } from "@src/db/schema";
import { Accounts, Blocks, ProposalDeposits, Proposals, ProposalVotes } from "@src/db/schema";
import type {
  ListProposalDepositsResponse,
  ListProposalsResponse,
  ListProposalVotesResponse,
  ProposalDetail,
  ProposalStatus,
  ProposalSummary
} from "@src/http-schemas/proposals.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

export interface ProposalsPage {
  status?: ProposalStatus;
  limit: number;
  before?: number;
}

export interface ProposalVotesPage {
  limit: number;
  before?: string;
}

type ProposalRow = typeof Proposals.$inferSelect;
type VoteOption = (typeof voteOption.enumValues)[number];

const PROPOSAL_WITH_PROPOSER_COLUMNS = { proposal: Proposals, proposer: Accounts.address };

/**
 * Read side of the gov tables. Proposals are a few hundred rows read newest first by key; a proposal's votes are one range of
 * the `(proposal_id, voter_account_id)` key, counted per option and paged by the height of each voter's latest vote.
 */
@singleton()
export class ProposalQueryService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list({ status, limit, before }: ProposalsPage): Promise<ListProposalsResponse["data"]> {
    const rows = await this.#db
      .select(PROPOSAL_WITH_PROPOSER_COLUMNS)
      .from(Proposals)
      .leftJoin(Accounts, eq(Accounts.id, Proposals.proposerAccountId))
      .where(and(status === undefined ? undefined : eq(Proposals.status, status), before === undefined ? undefined : lt(Proposals.id, before)))
      .orderBy(desc(Proposals.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);

    return {
      proposals: page.map(row => toProposalSummary(row.proposal, row.proposer)),
      nextCursor: rows.length > limit ? page[page.length - 1].proposal.id : null
    };
  }

  async getById(id: number): Promise<ProposalDetail | null> {
    const [row] = await this.#db
      .select(PROPOSAL_WITH_PROPOSER_COLUMNS)
      .from(Proposals)
      .leftJoin(Accounts, eq(Accounts.id, Proposals.proposerAccountId))
      .where(eq(Proposals.id, id));
    if (!row) {
      return null;
    }

    const { proposal } = row;
    return {
      ...toProposalSummary(proposal, row.proposer),
      summary: proposal.summary,
      metadata: proposal.metadata,
      messages: proposal.messages,
      finalTally: toFinalTally(proposal),
      votes: await this.#countVotes(id)
    };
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

function toProposalSummary(proposal: ProposalRow, proposer: string | null): ProposalSummary {
  return {
    id: proposal.id,
    title: proposal.title,
    status: proposal.status,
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
