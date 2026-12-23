import { and, desc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, Proposals, ProposalVotes } from "@src/db/schema";
import { readProposalContent } from "@src/gov/proposal-content";
import type { AddressProposalVotes } from "@src/http-schemas/address-proposal-votes.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { Registry } from "@src/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import { PROPOSAL_KIND, PROPOSAL_STATUS } from "@src/services/proposal-query/proposal-columns";

/** Votes are keyed by proposal first, so an address's votes are one key lookup for each of the chain's few hundred proposals. */
@singleton()
export class AddressProposalVotesService {
  readonly #db: ChainDatabase;
  readonly #registry: Registry;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(TYPE_REGISTRY) registry: Registry) {
    this.#db = db;
    this.#registry = registry;
  }

  async list(address: string): Promise<AddressProposalVotes> {
    const [account] = await this.#db.select({ id: Accounts.id }).from(Accounts).where(eq(Accounts.address, address));
    if (!account) {
      return [];
    }

    const rows = await this.#db
      .select({
        id: Proposals.id,
        title: Proposals.title,
        messages: sql<unknown>`CASE WHEN ${Proposals.title} IS NULL THEN ${Proposals.messages} END`,
        kind: PROPOSAL_KIND,
        status: PROPOSAL_STATUS,
        options: ProposalVotes.options,
        height: ProposalVotes.height,
        datetime: Blocks.datetime
      })
      .from(Proposals)
      .innerJoin(ProposalVotes, and(eq(ProposalVotes.proposalId, Proposals.id), eq(ProposalVotes.voterAccountId, account.id)))
      .leftJoin(Blocks, eq(Blocks.height, ProposalVotes.height))
      .orderBy(desc(Proposals.id));

    return rows.map(({ id, title, messages, kind, status, options, height, datetime }) => ({
      id,
      title: title ?? readProposalContent(messages, this.#registry).title,
      kind,
      status,
      vote: { options, height, datetime: datetime?.toISOString() ?? null }
    }));
  }
}
