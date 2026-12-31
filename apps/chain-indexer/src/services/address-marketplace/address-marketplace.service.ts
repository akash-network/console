import type { SQL } from "drizzle-orm";
import { desc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, Deployments, Leases, Providers } from "@src/db/schema";
import type { AddressMarketplaceTotals, LeaseTotal } from "@src/http-schemas/address-marketplace.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

const NOTHING: AddressMarketplaceTotals = { deployments: { total: 0, active: 0 }, spending: [], provider: null };

/** What an address does on Akash's marketplace: what its deployments cost it, and what its provider earns. */
@singleton()
export class AddressMarketplaceService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async readTotals(address: string): Promise<AddressMarketplaceTotals> {
    const [[account], [latestBlock]] = await Promise.all([
      this.#db.select({ id: Accounts.id }).from(Accounts).where(eq(Accounts.address, address)),
      this.#db.select({ height: Blocks.height }).from(Blocks).orderBy(desc(Blocks.height)).limit(1)
    ]);
    if (!account || !latestBlock) {
      return NOTHING;
    }

    const [[deployments], spending, [provider], earnings] = await Promise.all([
      this.#db
        .select({
          total: sql<number>`count(*)::integer`,
          active: sql<number>`(count(*) FILTER (WHERE COALESCE(${Deployments.closedHeight}, ${Deployments.leasesClosedHeight}) IS NULL))::integer`
        })
        .from(Deployments)
        .where(eq(Deployments.ownerAccountId, account.id)),
      this.#totalLeases(eq(Deployments.ownerAccountId, account.id), latestBlock.height),
      this.#db.select({ hostUri: Providers.hostUri, deletedHeight: Providers.deletedHeight }).from(Providers).where(eq(Providers.ownerAccountId, account.id)),
      this.#totalLeases(eq(Leases.providerAccountId, account.id), latestBlock.height)
    ]);

    return { deployments, spending, provider: provider ? { hostUri: provider.hostUri, isRegistered: provider.deletedHeight === null, earnings } : null };
  }

  async #totalLeases(whose: SQL, height: number): Promise<LeaseTotal[]> {
    const isActive = sql`${Leases.closedHeight} IS NULL AND ${Leases.predictedClosedHeight} > ${height}`;
    const hardware = sql<LeaseTotal["hardware"]>`CASE WHEN ${Leases.gpuUnits} > 0 THEN 'gpu' ELSE 'cpu' END`;
    const paidBlocks = sql`LEAST(${height}::bigint, COALESCE(${Leases.closedHeight}, ${Leases.predictedClosedHeight})) - ${Leases.createdHeight}`;

    return await this.#db
      .select({
        hardware: hardware.as("hardware"),
        denom: Leases.denom,
        amount: sql<string>`trunc(sum((${paidBlocks}) * ${Leases.price}))::text`,
        leases: sql<number>`count(*)::integer`,
        activeLeases: sql<number>`(count(*) FILTER (WHERE ${isActive}))::integer`,
        amountPerBlock: sql<string>`COALESCE(sum(${Leases.price}) FILTER (WHERE ${isActive}), 0)::text`
      })
      .from(Leases)
      .innerJoin(Deployments, eq(Deployments.id, Leases.deploymentId))
      .where(whose)
      .groupBy(sql`hardware`, Leases.denom)
      .orderBy(sql`hardware DESC`, Leases.denom);
  }
}
