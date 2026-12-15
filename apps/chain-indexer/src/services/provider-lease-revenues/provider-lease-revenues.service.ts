import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, DeploymentEvents, Leases, MAX_INDEXED_MEMO_LENGTH, Messages, MessageTypes, Providers, Transactions } from "@src/db/schema";
import type { ProviderLeaseRevenue } from "@src/http-schemas/provider-lease-revenues.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

interface RevenueRow extends Record<string, unknown> {
  host_uri: string;
  usd_earned: string;
}

const CREATE_LEASE_MESSAGE_TYPES = ["/akash.market.v1beta4.MsgCreateLease", "/akash.market.v1beta5.MsgCreateLease"];

/** Spelled as the memo index's own predicate, without which the planner cannot use that index; the route asks for no longer memo. */
const isWithinTheMemoIndex = sql`length(${Transactions.memo}) <= ${sql.raw(String(MAX_INDEXED_MEMO_LENGTH))}`;

/**
 * What each provider earned from the dollar-priced leases of the deployments that took a lease through a transaction with a given memo,
 * which is how the leases a managed wallet paid for are told apart. A lease counts from its creation to its close, or to now while open.
 */
@singleton()
export class ProviderLeaseRevenuesService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list({ memo, afterHeight }: { memo: string; afterHeight: number }): Promise<ProviderLeaseRevenue[]> {
    const createLeaseTypes = sql.join(
      CREATE_LEASE_MESSAGE_TYPES.map(type => sql`${type}`),
      sql`, `
    );

    const rows = await this.#db.execute<RevenueRow>(sql`
      WITH memo_deployments AS (
        SELECT DISTINCT ${DeploymentEvents.deploymentId} AS deployment_id
        FROM ${DeploymentEvents}
        INNER JOIN ${Transactions} ON ${Transactions.height} = ${DeploymentEvents.height} AND ${Transactions.index} = ${DeploymentEvents.txIndex}
        INNER JOIN ${Messages}
          ON ${Messages.height} = ${DeploymentEvents.height} AND ${Messages.txIndex} = ${DeploymentEvents.txIndex} AND ${Messages.index} = ${DeploymentEvents.msgIndex}
        INNER JOIN ${MessageTypes} ON ${MessageTypes.id} = ${Messages.typeId} AND ${MessageTypes.type} IN (${createLeaseTypes})
        WHERE ${DeploymentEvents.type} = 'lease_created' AND ${DeploymentEvents.height} > ${afterHeight} AND ${Transactions.memo} = ${memo}
          AND ${isWithinTheMemoIndex}
      ),
      billed_leases AS (
        SELECT ${Leases.providerAccountId} AS provider_account_id,
               round(
                 (LEAST((SELECT max(${Blocks.height}) FROM ${Blocks}), COALESCE(${Leases.closedHeight}, ${Leases.predictedClosedHeight})) - ${Leases.createdHeight})
                   * ${Leases.price} / 1000000,
                 2
               ) AS usd_spent
        FROM memo_deployments
        INNER JOIN ${Leases} ON ${Leases.deploymentId} = memo_deployments.deployment_id
        WHERE ${Leases.denom} IN ('uusdc', 'uact')
      )
      SELECT ${Providers.hostUri} AS host_uri, sum(billed_leases.usd_spent)::text AS usd_earned
      FROM billed_leases
      INNER JOIN ${Providers} ON ${Providers.ownerAccountId} = billed_leases.provider_account_id
      GROUP BY ${Providers.hostUri}
      ORDER BY sum(billed_leases.usd_spent) DESC, ${Providers.hostUri}
    `);

    return rows.map(row => ({ hostUri: row.host_uri, usdEarned: row.usd_earned }));
  }
}
