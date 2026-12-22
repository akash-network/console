import type { SQL } from "drizzle-orm";
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, Messages, MessageTypes, Proposals, ProposalVotes, Transactions, Validators } from "@src/db/schema";
import { VOTE_MESSAGE_TYPES } from "@src/gov/gov-deriver";
import type { ListProposalValidatorVotesResponse, ListProposalVotesResponse, VoteOption } from "@src/http-schemas/proposals.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

export interface ProposalVotesPage {
  option?: VoteOption;
  limit: number;
  before?: string;
}

/**
 * Read side of the votes on one proposal, a range of the `(proposal_id, voter_account_id)` key holding each voter's latest vote.
 * The transaction of a vote is not stored with it, so it is found among the messages of the vote's block.
 */
@singleton()
export class ProposalVotesService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  /** Null when no proposal has that id, so an unknown proposal is told apart from one nobody voted on. */
  async list(proposalId: number, { option, limit, before }: ProposalVotesPage): Promise<ListProposalVotesResponse["data"] | null> {
    if (!(await this.#hasProposal(proposalId))) {
      return null;
    }

    const cursor = before?.split("-").map(Number);
    const newestVotes = this.#db
      .select()
      .from(ProposalVotes)
      .where(
        and(
          eq(ProposalVotes.proposalId, proposalId),
          option === undefined ? undefined : sql`${ProposalVotes.options} @> ${JSON.stringify([{ option }])}::jsonb`,
          cursor === undefined ? undefined : sql`(${ProposalVotes.height}, ${ProposalVotes.voterAccountId}) < (${cursor[0]}, ${cursor[1]})`
        )
      )
      .orderBy(desc(ProposalVotes.height), desc(ProposalVotes.voterAccountId))
      .limit(limit + 1)
      .as("newest_votes");
    const rows = await this.#db
      .select({
        voter: Accounts.address,
        voterAccountId: newestVotes.voterAccountId,
        options: newestVotes.options,
        height: newestVotes.height,
        datetime: Blocks.datetime,
        txHash: this.#voteTxHash(proposalId, newestVotes.height, Accounts.address)
      })
      .from(newestVotes)
      .innerJoin(Accounts, eq(Accounts.id, newestVotes.voterAccountId))
      .leftJoin(Blocks, eq(Blocks.height, newestVotes.height))
      .orderBy(desc(newestVotes.height), desc(newestVotes.voterAccountId));
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      votes: page.map(({ voter, options, height, datetime, txHash }) => ({ voter, options, height, datetime: toIsoOrNull(datetime), txHash })),
      nextCursor: rows.length > limit ? `${last.height}-${last.voterAccountId}` : null
    };
  }

  /** Null when no proposal has that id. A validator that left the active set since is only listed when it voted. */
  async listByValidator(proposalId: number): Promise<ListProposalValidatorVotesResponse["data"] | null> {
    if (!(await this.#hasProposal(proposalId))) {
      return null;
    }

    const rows = await this.#db
      .select({
        operatorAddress: Validators.operatorAddress,
        accountAddress: Validators.accountAddress,
        moniker: Validators.moniker,
        avatarUrl: Validators.keybaseAvatarUrl,
        status: Validators.status,
        tokens: Validators.tokens,
        options: ProposalVotes.options,
        height: ProposalVotes.height,
        datetime: Blocks.datetime,
        txHash: this.#voteTxHash(proposalId, ProposalVotes.height, Accounts.address)
      })
      .from(Validators)
      .leftJoin(Accounts, eq(Accounts.address, Validators.accountAddress))
      .leftJoin(ProposalVotes, and(eq(ProposalVotes.voterAccountId, Accounts.id), eq(ProposalVotes.proposalId, proposalId)))
      .leftJoin(Blocks, eq(Blocks.height, ProposalVotes.height))
      .where(or(eq(Validators.status, "bonded"), isNotNull(ProposalVotes.height)))
      .orderBy(sql`${Validators.tokens} DESC NULLS LAST`, asc(Validators.operatorAddress));

    return rows.map(({ options, height, datetime, txHash, ...validator }) => ({
      ...validator,
      vote: options && height !== null ? { options, height, datetime: toIsoOrNull(datetime), txHash } : null
    }));
  }

  async #hasProposal(id: number): Promise<boolean> {
    const [proposal] = await this.#db.select({ id: Proposals.id }).from(Proposals).where(eq(Proposals.id, id));
    return proposal !== undefined;
  }

  #voteTxHash(proposalId: number, height: AnyPgColumn, voter: AnyPgColumn): SQL<string | null> {
    const latestVoteTx = this.#db
      .select({ hash: sql`upper(encode(${Transactions.hash}, 'hex'))` })
      .from(Messages)
      .innerJoin(MessageTypes, eq(MessageTypes.id, Messages.typeId))
      .innerJoin(Transactions, and(eq(Transactions.height, Messages.height), eq(Transactions.index, Messages.txIndex)))
      .where(
        and(
          eq(Messages.height, height),
          inArray(MessageTypes.type, VOTE_MESSAGE_TYPES),
          eq(Transactions.code, 0),
          sql`${Messages.body}->>'proposalId' = ${String(proposalId)}`,
          sql`${Messages.body}->>'voter' = ${voter}`
        )
      )
      .orderBy(desc(Messages.txIndex), desc(Messages.index))
      .limit(1);

    return sql<string | null>`(${latestVoteTx})`;
  }
}

function toIsoOrNull(datetime: Date | null): string | null {
  return datetime?.toISOString() ?? null;
}
