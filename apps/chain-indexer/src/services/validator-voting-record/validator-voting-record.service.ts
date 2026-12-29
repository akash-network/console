import { and, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, Messages, MessageTypes, Proposals, ProposalVotes, Transactions, Validators } from "@src/db/schema";
import { readProposalContent } from "@src/gov/proposal-content";
import { ENDED_PROPOSAL_STATUSES } from "@src/gov/proposal-fill";
import type { ValidatorProposalVotes, VotingRecord } from "@src/http-schemas/validator-voting-record.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { Registry } from "@src/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import { PROPOSAL_KIND, PROPOSAL_STATUS } from "@src/services/proposal-query/proposal-columns";

const CREATE_VALIDATOR = "/cosmos.staking.v1beta1.MsgCreateValidator";

/** Votes held before the chain's first block are left out, since no block recorded who cast them. */
const WAS_VOTED_ON_CHAIN = and(isNotNull(Proposals.submitHeight), isNotNull(Proposals.votingEndTime));

/**
 * What each validator did with the proposals it could vote on, which are the ones whose voting ended after it was created.
 * A validator without a create message came with the chain's genesis, so it could vote on all of them.
 */
@singleton()
export class ValidatorVotingRecordService {
  readonly #db: ChainDatabase;
  readonly #registry: Registry;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(TYPE_REGISTRY) registry: Registry) {
    this.#db = db;
    this.#registry = registry;
  }

  /** Leaves open votes out, so a validator that still has time to vote is not counted as having skipped one. */
  async listByOperatorAddress(operatorAddress?: string): Promise<Map<string, VotingRecord>> {
    const created = this.#createdValidators();
    const rows = await this.#db
      .with(created)
      .select({
        operatorAddress: Validators.operatorAddress,
        createdTime: created.time,
        possible: sql<number>`count(${Proposals.id})::integer`,
        cast: sql<number>`count(${ProposalVotes.proposalId})::integer`
      })
      .from(Validators)
      .leftJoin(created, eq(created.operatorAddress, Validators.operatorAddress))
      .leftJoin(Accounts, eq(Accounts.address, Validators.accountAddress))
      .leftJoin(
        Proposals,
        and(
          WAS_VOTED_ON_CHAIN,
          inArray(Proposals.status, [...ENDED_PROPOSAL_STATUSES]),
          or(isNull(created.time), gt(Proposals.votingEndTime, sql`${created.time}`))
        )
      )
      .leftJoin(ProposalVotes, and(eq(ProposalVotes.proposalId, Proposals.id), eq(ProposalVotes.voterAccountId, Accounts.id)))
      .where(operatorAddress === undefined ? undefined : eq(Validators.operatorAddress, operatorAddress))
      .groupBy(Validators.operatorAddress, created.time);

    return new Map(
      rows.map(({ operatorAddress, createdTime, possible, cast }) => [operatorAddress, { createdTime: toIsoOrNull(createdTime), possible, cast }])
    );
  }

  /** Null when no indexed validator has that operator address. */
  async listProposals(operatorAddress: string): Promise<ValidatorProposalVotes | null> {
    const record = (await this.listByOperatorAddress(operatorAddress)).get(operatorAddress);
    if (!record) {
      return null;
    }

    const rows = await this.#db
      .select({
        id: Proposals.id,
        title: Proposals.title,
        messages: sql<unknown>`CASE WHEN ${Proposals.title} IS NULL THEN ${Proposals.messages} END`,
        kind: PROPOSAL_KIND,
        status: PROPOSAL_STATUS,
        votingEndTime: Proposals.votingEndTime,
        options: ProposalVotes.options,
        voteHeight: ProposalVotes.height,
        voteTime: Blocks.datetime
      })
      .from(Proposals)
      .innerJoin(Validators, eq(Validators.operatorAddress, operatorAddress))
      .leftJoin(Accounts, eq(Accounts.address, Validators.accountAddress))
      .leftJoin(ProposalVotes, and(eq(ProposalVotes.proposalId, Proposals.id), eq(ProposalVotes.voterAccountId, Accounts.id)))
      .leftJoin(Blocks, eq(Blocks.height, ProposalVotes.height))
      .where(and(WAS_VOTED_ON_CHAIN, record.createdTime === null ? undefined : gt(Proposals.votingEndTime, new Date(record.createdTime))))
      .orderBy(desc(Proposals.id));

    return {
      ...record,
      proposals: rows.map(({ id, title, messages, kind, status, votingEndTime, options, voteHeight, voteTime }) => ({
        id,
        title: title ?? readProposalContent(messages, this.#registry).title,
        kind,
        status,
        votingEndTime: toIsoOrNull(votingEndTime),
        vote: options && voteHeight !== null ? { options, height: voteHeight, datetime: toIsoOrNull(voteTime) } : null
      }))
    };
  }

  /** Looks up the type's id and each message's time on their own, since the planner cannot tell how rare the type is and reads every message or block for a join. */
  #createdValidators() {
    const createValidatorTypeId = this.#db.select({ id: MessageTypes.id }).from(MessageTypes).where(eq(MessageTypes.type, CREATE_VALIDATOR));
    const succeededAt = this.#db
      .select({ datetime: Blocks.datetime })
      .from(Transactions)
      .innerJoin(Blocks, eq(Blocks.height, Transactions.height))
      .where(and(eq(Transactions.height, Messages.height), eq(Transactions.index, Messages.txIndex), eq(Transactions.code, 0)));

    return this.#db.$with("created_validators").as(
      this.#db
        .select({
          operatorAddress: sql<string>`${Messages.body}->>'validatorAddress'`.as("created_operator_address"),
          time: sql<Date | null>`min((${succeededAt}))`.mapWith(Blocks.datetime).as("created_time")
        })
        .from(Messages)
        .where(eq(Messages.typeId, sql`(${createValidatorTypeId})`))
        .groupBy(sql`${Messages.body}->>'validatorAddress'`)
    );
  }
}

function toIsoOrNull(time: Date | null): string | null {
  return time?.toISOString() ?? null;
}
