import { eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { DeploymentEvents, IndexerState, LeaseMemoDeployments, NetworkState, Transactions } from "@src/db/schema";
import { advanceCheckpoint } from "@src/pipeline/checkpoint";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { isWithinTheMemoIndex, LEASE_MEMO_DEPLOYMENTS_STREAM, memoLeaseEventsJoin } from "@src/services/provider-lease-revenues/memo-lease-events";

/** About a week of blocks, so a first run over the whole chain commits its progress in steps that each stay far under the writer statement timeout. */
export const FOLD_BATCH_BLOCKS = 100_000;

/**
 * Folds the deployments leased through a memo transaction into `lease_memo_deployments`, up to the last aggregated block,
 * whose akash rows are committed together with every block below it.
 */
@singleton()
export class LeaseMemoDeploymentsJob {
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("LEASE_MEMO_DEPLOYMENTS");
  }

  async run(signal: AbortSignal): Promise<void> {
    const targetHeight = await this.#readAggregatedHeight();
    const startHeight = await this.#readFoldedHeight();
    let foldedHeight = startHeight;
    let foldedRows = 0;

    while (foldedHeight < targetHeight) {
      signal.throwIfAborted();
      const toHeight = Math.min(foldedHeight + FOLD_BATCH_BLOCKS, targetHeight);
      foldedRows += await this.#fold(foldedHeight, toHeight);
      foldedHeight = toHeight;
    }

    this.#logger.info({ event: "LEASE_MEMO_DEPLOYMENTS_FOLDED", fromHeight: startHeight, toHeight: foldedHeight, rows: foldedRows });
  }

  async #fold(afterHeight: number, toHeight: number): Promise<number> {
    return await this.#db.transaction(async tx => {
      const inserted = await tx.execute(sql`
        INSERT INTO ${LeaseMemoDeployments} (memo, deployment_id, last_lease_height)
        SELECT ${Transactions.memo}, ${DeploymentEvents.deploymentId}, max(${DeploymentEvents.height})
        ${memoLeaseEventsJoin}
        WHERE ${DeploymentEvents.type} = 'lease_created' AND ${DeploymentEvents.height} > ${afterHeight} AND ${DeploymentEvents.height} <= ${toHeight}
          AND ${Transactions.memo} <> '' AND ${isWithinTheMemoIndex}
        GROUP BY ${Transactions.memo}, ${DeploymentEvents.deploymentId}
        ON CONFLICT (memo, deployment_id)
        DO UPDATE SET last_lease_height = GREATEST(${LeaseMemoDeployments.lastLeaseHeight}, EXCLUDED.last_lease_height)
      `);
      await advanceCheckpoint(tx, LEASE_MEMO_DEPLOYMENTS_STREAM, toHeight);
      return inserted.count;
    });
  }

  async #readAggregatedHeight(): Promise<number> {
    const [state] = await this.#db.select({ height: NetworkState.lastAggregatedHeight }).from(NetworkState);
    return state?.height ?? 0;
  }

  async #readFoldedHeight(): Promise<number> {
    const [state] = await this.#db.select({ height: IndexerState.lastHeight }).from(IndexerState).where(eq(IndexerState.stream, LEASE_MEMO_DEPLOYMENTS_STREAM));
    return state?.height ?? 0;
  }
}
