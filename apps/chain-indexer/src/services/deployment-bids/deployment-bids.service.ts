import { and, asc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { inject, singleton } from "tsyringe";

import { Accounts, Bids, Blocks, Deployments, Leases } from "@src/db/schema";
import type { ListDeploymentBidsResponse } from "@src/http-schemas/deployment-bids.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { toBidOutcome } from "@src/services/deployment-bids/bid-outcome";
import { microUsdOf } from "@src/services/usd-price/micro-usd";

export interface DeploymentBidsPage {
  limit: number;
  after?: string;
}

const CreatedBlocks = alias(Blocks, "created_block");
const ClosedBlocks = alias(Blocks, "closed_block");

const IS_LEASED = sql<boolean>`EXISTS (
  SELECT 1 FROM ${Leases}
  WHERE ${Leases.deploymentId} = ${Bids.deploymentId} AND ${Leases.gseq} = ${Bids.gseq} AND ${Leases.oseq} = ${Bids.oseq}
    AND ${Leases.bseq} = ${Bids.bseq} AND ${Leases.providerAccountId} = ${Bids.providerAccountId}
)`;

/** Every bid placed on a deployment's orders, losing and closed ones included, read as one range of the bids key and paged in its order. */
@singleton()
export class DeploymentBidsService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  /** Null when no deployment has that owner and dseq, so an unknown deployment is told apart from one nobody bid on. */
  async list(owner: string, dseq: string, { limit, after }: DeploymentBidsPage): Promise<ListDeploymentBidsResponse["data"] | null> {
    const [deployment] = await this.#db
      .select({ id: Deployments.id })
      .from(Deployments)
      .innerJoin(Accounts, eq(Accounts.id, Deployments.ownerAccountId))
      .where(and(eq(Accounts.address, owner), eq(Deployments.dseq, dseq)));
    if (!deployment) {
      return null;
    }

    const cursor = after?.split("-").map(Number);
    const rows = await this.#db
      .select({
        gseq: Bids.gseq,
        oseq: Bids.oseq,
        bseq: Bids.bseq,
        providerAccountId: Bids.providerAccountId,
        provider: Accounts.address,
        state: Bids.state,
        leased: IS_LEASED,
        denom: Bids.denom,
        amount: Bids.price,
        microUsdPerBlock: microUsdOf(Bids.price, Bids.denom, CreatedBlocks.datetime),
        createdHeight: Bids.createdHeight,
        createdAt: CreatedBlocks.datetime,
        closedHeight: Bids.closedHeight,
        closedAt: ClosedBlocks.datetime,
        closedBySettlement: Bids.closedBySettlement
      })
      .from(Bids)
      .innerJoin(Accounts, eq(Accounts.id, Bids.providerAccountId))
      .leftJoin(CreatedBlocks, eq(CreatedBlocks.height, Bids.createdHeight))
      .leftJoin(ClosedBlocks, eq(ClosedBlocks.height, Bids.closedHeight))
      .where(
        and(
          eq(Bids.deploymentId, deployment.id),
          cursor === undefined
            ? undefined
            : sql`(${Bids.gseq}, ${Bids.oseq}, ${Bids.bseq}, ${Bids.providerAccountId}) > (${cursor[0]}, ${cursor[1]}, ${cursor[2]}, ${cursor[3]})`
        )
      )
      .orderBy(asc(Bids.gseq), asc(Bids.oseq), asc(Bids.bseq), asc(Bids.providerAccountId))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      bids: page.map(row => ({
        gseq: row.gseq,
        oseq: row.oseq,
        bseq: row.bseq,
        provider: row.provider,
        state: row.state,
        outcome: toBidOutcome(row.state, row.leased),
        price: { denom: row.denom, amount: row.amount },
        microUsdPerBlock: row.microUsdPerBlock,
        createdHeight: row.createdHeight,
        createdAt: row.createdAt?.toISOString() ?? null,
        closedHeight: row.closedHeight,
        closedAt: row.closedAt?.toISOString() ?? null,
        closedBySettlement: row.closedBySettlement
      })),
      nextCursor: rows.length > limit ? `${last.gseq}-${last.oseq}-${last.bseq}-${last.providerAccountId}` : null
    };
  }
}
