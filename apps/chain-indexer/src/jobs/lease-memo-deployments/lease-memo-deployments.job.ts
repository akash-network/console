import { eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { DeploymentEvents, IndexerState, LeaseMemoDeployments, NetworkState, Transactions } from "@src/db/schema";
import { advanceCheckpoint } from "@src/pipeline/checkpoint";
import { readModulesUnderReplay } from "@src/pipeline/module-replay/replay-markers";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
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
      const batchRows = await this.#fold(foldedHeight, toHeight);
      if (batchRows === null) {
        this.#logger.info({ event: "LEASE_MEMO_DEPLOYMENTS_RESET_DURING_RUN", fromHeight: startHeight, stoppedAtHeight: foldedHeight, rows: foldedRows });
        return;
      }
      foldedRows += batchRows;
      foldedHeight = toHeight;
    }

    this.#logger.info({ event: "LEASE_MEMO_DEPLOYMENTS_FOLDED", fromHeight: startHeight, toHeight: foldedHeight, rows: foldedRows });
  }

  /** Returns null, folding nothing, when an akash reset has taken over the table since the run read its starting height; the locks follow the reset's truncate order so the two cannot deadlock. */
  async #fold(afterHeight: number, toHeight: number): Promise<number | null> {
    return await this.#db.transaction(async tx => {
      await tx.execute(sql`LOCK TABLE ${DeploymentEvents} IN ACCESS SHARE MODE`);
      await tx.execute(sql`LOCK TABLE ${LeaseMemoDeployments} IN ROW EXCLUSIVE MODE`);
      if (!(await this.#isStillFoldedUpTo(tx, afterHeight))) return null;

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

  async #isStillFoldedUpTo(tx: ChainTransaction, afterHeight: number): Promise<boolean> {
    if ((await readModulesUnderReplay(tx)).includes("akash")) return false;
    const [state] = await tx.select({ height: IndexerState.lastHeight }).from(IndexerState).where(eq(IndexerState.stream, LEASE_MEMO_DEPLOYMENTS_STREAM));
    return (state?.height ?? 0) === afterHeight;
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
