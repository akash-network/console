import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, Proposals, ProposalVotes, type WeightedVoteOption } from "@src/db/schema";
import type { ChainVote } from "@src/gov/gov-votes-query";
import { decodeVotes, encodeVotesRequest, VOTES_PATH } from "@src/gov/gov-votes-query";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import type { CheckDifference, CheckedValues, CheckOutcome, ExplorerCheck } from "@src/jobs/explorer-check/explorer-check";
import { diffValues } from "@src/jobs/explorer-check/explorer-check";
import { readAtCheckpoint } from "@src/jobs/explorer-check/read-at-checkpoint";
import { SYNC_STREAM } from "@src/pipeline/block-committer.service";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

/** Public nodes keep the state of about three weeks. */
const MAX_DAYS_SINCE_VOTE_ENDED = 14;

interface VotedProposal {
  id: number;
  /** The last height at which the chain still holds the proposal's votes. */
  votedUntil: number;
  votes: Array<{ voter: string; options: WeightedVoteOption[] }>;
  /** Those whose last vote came in the very block that counted the votes, so that no height of the chain still shows it. */
  votersInLastBlock: Set<string>;
}

/** Every vote on the proposals in voting now, and on those whose vote ended lately as they stood just before the count. */
@singleton()
export class VotesCheck implements ExplorerCheck {
  readonly name = "votes";
  readonly #db: ChainDatabase;
  readonly #chain: ChainStateReader;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(ChainStateReader) chain: ChainStateReader) {
    this.#db = db;
    this.#chain = chain;
  }

  async run(signal: AbortSignal): Promise<CheckOutcome> {
    const index = await readAtCheckpoint(this.#db, { stream: SYNC_STREAM, module: "gov" }, (tx, height) => this.#readProposals(tx, height));
    if (index.status === "skipped") return index;

    const differences: CheckDifference[] = [];
    for (const { id, votedUntil, votes, votersInLastBlock } of index.rows) {
      const onChain = await this.#chain.readAll(VOTES_PATH, pageKey => encodeVotesRequest(id, pageKey), decodeVotes, { height: votedUntil, signal });
      const comparable = onChain.filter(({ voter }) => !votersInLastBlock.has(voter));
      differences.push(...diffValues(`proposal ${id}`, voteValues(comparable), voteValues(votes)));
    }

    return { status: "compared", height: index.height, compared: index.rows.reduce((total, { votes }) => total + votes.length, 0), differences };
  }

  async #readProposals(tx: ChainTransaction, height: number): Promise<VotedProposal[]> {
    const proposals = await tx.execute<{ id: string; voted_until: string }>(sql`
      SELECT id, voted_until
      FROM (
        SELECT
          ${Proposals.id} AS id,
          CASE
            WHEN ${Proposals.status} = 'voting_period' THEN ${height}::bigint
            ELSE (SELECT ${Blocks.height} FROM ${Blocks} WHERE ${Blocks.datetime} < ${Proposals.votingEndTime} ORDER BY ${Blocks.datetime} DESC LIMIT 1)
          END AS voted_until
        FROM ${Proposals}
        WHERE ${Proposals.status} = 'voting_period'
          OR ${Proposals.votingEndTime} > (SELECT ${Blocks.datetime} FROM ${Blocks} WHERE ${Blocks.height} = ${height}) - make_interval(days => ${MAX_DAYS_SINCE_VOTE_ENDED}::int)
      ) AS voted
      ORDER BY id
    `);

    const voted: VotedProposal[] = [];
    for (const { id, voted_until: votedUntil } of proposals) {
      const votes = await tx
        .select({ voter: Accounts.address, options: ProposalVotes.options, height: ProposalVotes.height })
        .from(ProposalVotes)
        .innerJoin(Accounts, sql`${Accounts.id} = ${ProposalVotes.voterAccountId}`)
        .where(sql`${ProposalVotes.proposalId} = ${id}`);
      const isInLastBlock = ({ height }: { height: number }) => height > Number(votedUntil);
      voted.push({
        id: Number(id),
        votedUntil: Number(votedUntil),
        votes: votes.filter(vote => !isInLastBlock(vote)),
        votersInLastBlock: new Set(votes.filter(isInLastBlock).map(({ voter }) => voter))
      });
    }
    return voted;
  }
}

function voteValues(votes: ChainVote[]): CheckedValues {
  return new Map(votes.map(({ voter, options }) => [voter, voteText(options)]));
}

function voteText(options: ChainVote["options"]): string {
  return options
    .map(({ option, weight }) => `${option} ${Number(weight)}`)
    .sort()
    .join(", ");
}
