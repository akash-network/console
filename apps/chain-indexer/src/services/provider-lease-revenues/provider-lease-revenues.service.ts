import { eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, DeploymentEvents, IndexerState, LeaseMemoDeployments, Leases, Providers, Transactions } from "@src/db/schema";
import { setTransactionStatementTimeout } from "@src/db/statement-timeout";
import type { ProviderLeaseRevenue } from "@src/http-schemas/provider-lease-revenues.schema";
import type { EnvConfig } from "@src/providers/app-config.provider";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { isWithinTheMemoIndex, LEASE_MEMO_DEPLOYMENTS_STREAM, memoLeaseEventsJoin } from "@src/services/provider-lease-revenues/memo-lease-events";

interface RevenueRow extends Record<string, unknown> {
  host_uri: string;
  usd_earned: string;
}

/**
 * What each provider earned from the dollar-priced leases of the deployments that took a lease through a transaction with a given memo,
 * which is how the leases a managed wallet paid for are told apart. A lease counts from its creation to its close, or to now while open.
 */
@singleton()
export class ProviderLeaseRevenuesService {
  readonly #db: ChainDatabase;
  readonly #config: EnvConfig;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(APP_CONFIG) config: EnvConfig) {
    this.#db = db;
    this.#config = config;
  }

  /** One snapshot, so the folded height and the folded rows it vouches for are read as of the same moment. */
  async list({ memo, afterHeight }: { memo: string; afterHeight: number }): Promise<ProviderLeaseRevenue[]> {
    return await this.#db.transaction(
      async tx => {
        await setTransactionStatementTimeout(tx, this.#config.API_SLOW_STATEMENT_TIMEOUT_MS);
        const foldedHeight = await readFoldedHeight(tx);
        return await sumRevenues(tx, memo, afterHeight, foldedHeight);
      },
      { accessMode: "read only", isolationLevel: "repeatable read" }
    );
  }
}

async function readFoldedHeight(tx: ChainTransaction): Promise<number> {
  const [state] = await tx.select({ height: IndexerState.lastHeight }).from(IndexerState).where(eq(IndexerState.stream, LEASE_MEMO_DEPLOYMENTS_STREAM));
  return state?.height ?? 0;
}

/** The folded deployments cover the leases up to the folded height and the memo index the few blocks since, so the result is as fresh as the last block. */
async function sumRevenues(tx: ChainTransaction, memo: string, afterHeight: number, foldedHeight: number): Promise<ProviderLeaseRevenue[]> {
  const rows = await tx.execute<RevenueRow>(sql`
      WITH memo_deployments AS (
        SELECT ${LeaseMemoDeployments.deploymentId} AS deployment_id
        FROM ${LeaseMemoDeployments}
        WHERE ${LeaseMemoDeployments.memo} = ${memo} AND ${LeaseMemoDeployments.lastLeaseHeight} > ${afterHeight}
        UNION
        SELECT ${DeploymentEvents.deploymentId}
        ${memoLeaseEventsJoin}
        WHERE ${DeploymentEvents.type} = 'lease_created' AND ${DeploymentEvents.height} > ${Math.max(afterHeight, foldedHeight)} AND ${Transactions.memo} = ${memo}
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
