import type { SQL } from "drizzle-orm";
import { and, desc, eq, not, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, Deployments, Leases } from "@src/db/schema";
import type { ListProviderLeasesQuery, ListProviderLeasesResponse } from "@src/http-schemas/provider-leases.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { microUsdOf } from "@src/services/usd-price/micro-usd";

const IS_ACTIVE = sql<boolean>`(${Leases.closedHeight} IS NULL AND ${Leases.predictedClosedHeight} > (SELECT max(${Blocks.height}) FROM ${Blocks}))`;

const ONLY_LEASES_IN_STATE: Record<ListProviderLeasesQuery["state"], SQL | undefined> = {
  active: IS_ACTIVE,
  closed: not(IS_ACTIVE),
  all: undefined
};

/** A provider's leases newest first, read backwards through the provider's range of `leases_provider_created_covering_idx` and paged by key. */
@singleton()
export class ProviderLeasesService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list(provider: string, { state, limit, before }: ListProviderLeasesQuery): Promise<ListProviderLeasesResponse["data"]> {
    const [account] = await this.#db.select({ id: Accounts.id }).from(Accounts).where(eq(Accounts.address, provider));
    if (!account) {
      return { leases: [], nextCursor: null };
    }

    const cursor = before?.split("-");
    const rows = await this.#db
      .select({
        owner: Accounts.address,
        deploymentId: Leases.deploymentId,
        dseq: sql<string>`${Deployments.dseq}::text`,
        gseq: Leases.gseq,
        oseq: Leases.oseq,
        bseq: Leases.bseq,
        isActive: IS_ACTIVE,
        denom: Leases.denom,
        amount: Leases.price,
        microUsdPerBlock: microUsdOf(Leases.price, Leases.denom, Leases.createdAt),
        createdHeight: Leases.createdHeight,
        createdAt: Leases.createdAt,
        closedHeight: Leases.closedHeight,
        closedAt: Leases.closedAt,
        predictedClosedHeight: Leases.predictedClosedHeight
      })
      .from(Leases)
      .innerJoin(Deployments, eq(Deployments.id, Leases.deploymentId))
      .innerJoin(Accounts, eq(Accounts.id, Deployments.ownerAccountId))
      .where(
        and(
          eq(Leases.providerAccountId, account.id),
          ONLY_LEASES_IN_STATE[state],
          cursor === undefined
            ? undefined
            : sql`(${Leases.createdHeight}, ${Leases.deploymentId}, ${Leases.gseq}, ${Leases.oseq}, ${Leases.bseq}) < (${cursor[0]}::bigint, ${cursor[1]}::bigint, ${cursor[2]}::integer, ${cursor[3]}::integer, ${cursor[4]}::integer)`
        )
      )
      .orderBy(desc(Leases.createdHeight), desc(Leases.deploymentId), desc(Leases.gseq), desc(Leases.oseq), desc(Leases.bseq))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      leases: page.map(row => ({
        owner: row.owner,
        dseq: row.dseq,
        gseq: row.gseq,
        oseq: row.oseq,
        bseq: row.bseq,
        state: row.isActive ? "active" : "closed",
        price: { denom: row.denom, amount: row.amount },
        microUsdPerBlock: row.microUsdPerBlock,
        createdHeight: row.createdHeight,
        createdAt: row.createdAt.toISOString(),
        closedHeight: row.closedHeight,
        closedAt: row.closedAt?.toISOString() ?? null,
        predictedClosedHeight: row.predictedClosedHeight
      })),
      nextCursor: rows.length > limit ? `${last.createdHeight}-${last.deploymentId}-${last.gseq}-${last.oseq}-${last.bseq}` : null
    };
  }
}
