import { eq } from "drizzle-orm";
import { setTimeout as delay } from "node:timers/promises";
import { inject, singleton } from "tsyringe";

import { LeasesClosedHeightReconciler } from "@src/akash/leases-closed-height-reconciler.service";
import type { RawBlockRecord, SourcedRawBlockRecord } from "@src/archive/archive-layout";
import { fetchSourcedRawBlock } from "@src/archive/archive-layout";
import { BlockArchiveService } from "@src/archive/block-archive.service";
import type { EnvConfig } from "@src/config/env.config";
import { DeferredIndexService, isIndexMaintenanceRunning } from "@src/db/deferred-index.service";
import { Blocks, IndexerState } from "@src/db/schema";
import { GenesisImportService } from "@src/genesis/genesis-import.service";
import { BlockCommitterService, SYNC_STREAM } from "@src/pipeline/block-committer.service";
import { BlockDecoderService } from "@src/pipeline/block-decoder.service";
import { ChainContinuityError } from "@src/pipeline/chain-continuity-error";
import { SyncLagMetrics } from "@src/pipeline/sync-lag-metrics";
import { SyncLiveness } from "@src/pipeline/sync-liveness";
import { retryTransient } from "@src/pipeline/transient-retry";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { NoOtherRpcNodeError, RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import { StakingSnapshotService } from "@src/staking/staking-snapshot.service";

const PROGRESS_LOG_EVERY_BLOCKS = 100;

@singleton()
export class SyncRunnerService {
  readonly #db: ChainDatabase;
  readonly #pool: RpcClientPool;
  readonly #decoder: BlockDecoderService;
  readonly #committer: BlockCommitterService;
  readonly #archive: BlockArchiveService;
  readonly #genesisImport: GenesisImportService;
  readonly #stakingSnapshot: StakingSnapshotService;
  readonly #deferredIndexes: DeferredIndexService;
  readonly #leasesClosedHeight: LeasesClosedHeightReconciler;
  readonly #lag: SyncLagMetrics;
  readonly #liveness: SyncLiveness;
  readonly #config: EnvConfig;
  readonly #logger: LoggerService;

  #stopped = false;
  #lastHash: Buffer | null = null;
  #lastSnapshotHeight: number | null = null;
  #stakingSnapshotInFlight: Promise<void> | null = null;
  #tipRefreshTimer: NodeJS.Timeout | null = null;
  #tipRefreshInFlight = false;

  constructor(
    @inject(CHAIN_DB) db: ChainDatabase,
    @inject(RpcClientPool) pool: RpcClientPool,
    @inject(BlockDecoderService) decoder: BlockDecoderService,
    @inject(BlockCommitterService) committer: BlockCommitterService,
    @inject(BlockArchiveService) archive: BlockArchiveService,
    @inject(GenesisImportService) genesisImport: GenesisImportService,
    @inject(StakingSnapshotService) stakingSnapshot: StakingSnapshotService,
    @inject(DeferredIndexService) deferredIndexes: DeferredIndexService,
    @inject(LeasesClosedHeightReconciler) leasesClosedHeight: LeasesClosedHeightReconciler,
    @inject(SyncLagMetrics) lag: SyncLagMetrics,
    @inject(SyncLiveness) liveness: SyncLiveness,
    @inject(APP_CONFIG) config: EnvConfig,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#db = db;
    this.#pool = pool;
    this.#decoder = decoder;
    this.#committer = committer;
    this.#archive = archive;
    this.#genesisImport = genesisImport;
    this.#stakingSnapshot = stakingSnapshot;
    this.#deferredIndexes = deferredIndexes;
    this.#leasesClosedHeight = leasesClosedHeight;
    this.#lag = lag;
    this.#liveness = liveness;
    this.#config = config;
    this.#logger = logger;
    this.#logger.setContext("SYNC");
  }

  async start(): Promise<void> {
    try {
      await this.#run();
    } catch (error) {
      if (this.#stopped) {
        this.#logger.info({ event: "SYNC_STOPPED_DURING_SHUTDOWN" });
        return;
      }
      throw error;
    } finally {
      this.#stopTipRefresh();
      await this.#stopStakingSnapshot();
    }
  }

  async dispose(): Promise<void> {
    this.#stopped = true;
  }

  async #run(): Promise<void> {
    await this.#deferredIndexes.restore();
    await this.#leasesClosedHeight.reconcile();
    const { height, resumed } = await this.#resolveStartHeight();

    if (this.#config.GENESIS_IMPORT) {
      await this.#seedGenesisOrWarn(height, resumed);
    }

    let nextHeight = height;
    this.#logger.info({ event: "SYNC_STARTED", network: this.#config.NETWORK, nextHeight });
    this.#archive.logState();
    this.#liveness.recordProgress();
    this.#startTipRefresh();

    while (!this.#stopped) {
      const tipHeight = await this.#retryTransient(() => this.#pool.getTipHeight(), { event: "SYNC_TIP_FETCH_RETRY" });
      this.#lag.recordTip(tipHeight);

      if (nextHeight <= tipHeight) {
        while (nextHeight <= tipHeight && !this.#stopped) {
          const height = nextHeight;
          await this.#retryTransient(() => this.#syncBlock(height), { event: "SYNC_BLOCK_RETRY", height });
          nextHeight++;
        }
        if (this.#stopped) {
          return;
        }
        this.#maybeSnapshotStaking(nextHeight - 1);
        continue;
      }

      this.#liveness.recordProgress();
      this.#maybeSnapshotStaking(nextHeight - 1);
      if (this.#stopped) {
        return;
      }
      await delay(this.#config.SYNC_POLL_INTERVAL_MS);
    }
  }

  /**
   * Genesis is seeded only on a fresh start; a resume is already past genesis and seeding mid-chain is refused
   * by design. Turning GENESIS_IMPORT on after an indexer already has a sync checkpoint would otherwise skip the
   * seed with no trace, so warn when the flag is set on a resume whose genesis was never seeded.
   */
  async #seedGenesisOrWarn(height: number, resumed: boolean): Promise<void> {
    if (!resumed) {
      await this.#genesisImport.ensureSeeded(height);
      return;
    }

    if (!(await this.#genesisImport.hasSeeded())) {
      this.#logger.warn({ event: "GENESIS_IMPORT_SKIPPED_RESUMED_WITHOUT_MARKER", height });
    }
  }

  /** The loop reads the tip only between catch-up passes, so without this the block lag would freeze through a long catch-up or a block stuck in retries. */
  #startTipRefresh(): void {
    this.#tipRefreshTimer = setInterval(() => void this.#refreshTip(), this.#config.SYNC_TIP_REFRESH_INTERVAL_MS);
  }

  #stopTipRefresh(): void {
    clearInterval(this.#tipRefreshTimer ?? undefined);
  }

  async #refreshTip(): Promise<void> {
    if (this.#tipRefreshInFlight) {
      return;
    }
    this.#tipRefreshInFlight = true;
    try {
      this.#lag.recordTip(await this.#pool.getTipHeight());
    } catch (error) {
      this.#logger.debug({ event: "SYNC_TIP_REFRESH_FAILED", error });
    } finally {
      this.#tipRefreshInFlight = false;
    }
  }

  async #retryTransient<T>(operation: () => Promise<T>, logContext: { event: string; height?: number }): Promise<T> {
    return await retryTransient(operation, {
      isStopped: () => this.#stopped,
      logger: this.#logger,
      logContext,
      indexRestore: { isRunning: () => isIndexMaintenanceRunning(this.#db), onWait: () => this.#liveness.recordProgress() }
    });
  }

  /**
   * Reconciles the validator set after the observed tip is committed, even if a newer block appears before
   * the next poll — waiting until nextHeight > tip would skip the snapshot whenever live follow stays one
   * block behind. Throttled to one run per configured block interval and runs beside block sync, since it
   * can take minutes against a slow node and block sync never writes the staking tables it replaces.
   */
  #maybeSnapshotStaking(head: number): void {
    if (!this.#config.STAKING_SNAPSHOT_ENABLED || head < 1 || this.#stakingSnapshotInFlight) {
      return;
    }
    if (this.#lastSnapshotHeight !== null && head - this.#lastSnapshotHeight < this.#config.STAKING_SNAPSHOT_INTERVAL_BLOCKS) {
      return;
    }

    this.#stakingSnapshotInFlight = this.#snapshotStaking(head).finally(() => {
      this.#stakingSnapshotInFlight = null;
    });
  }

  /** A failed snapshot is logged and retried at the next head rather than halting the sync it rides alongside. */
  async #snapshotStaking(head: number): Promise<void> {
    try {
      await this.#stakingSnapshot.snapshot(head, () => this.#stopped);
      this.#lastSnapshotHeight = head;
    } catch (error) {
      this.#logger.error({ event: "STAKING_SNAPSHOT_FAILED", height: head, error });
    }
  }

  /** The snapshot checks the stop flag between pages, so the runner returns only once it has let go of the database. */
  async #stopStakingSnapshot(): Promise<void> {
    this.#stopped = true;
    await this.#stakingSnapshotInFlight;
  }

  /** The raw block is archived once it chains onto the last committed one and before decode and commit, so no block is committed unarchived, no unverified block is archived, and raw blocks survive even decoder bugs. */
  async #syncBlock(height: number): Promise<void> {
    const record = await this.#fetchVerifiedBlock(height);

    if (this.#archive.isEnabled()) {
      await this.#archive.putVerifiedStagedBlock(record);
    }

    const decoded = this.#decoder.decode(record.block, record.block_results);

    await this.#committer.commit(decoded);
    this.#lastHash = decoded.hash;
    this.#lag.recordCommitted(decoded.height, decoded.datetime);
    this.#liveness.recordProgress();

    if (height % PROGRESS_LOG_EVERY_BLOCKS === 0) {
      this.#logger.info({ event: "SYNC_PROGRESS", height, txCount: decoded.transactions.length });
    } else {
      this.#logger.debug({ event: "BLOCK_COMMITTED", height, txCount: decoded.transactions.length });
    }
  }

  /**
   * One node answering with a block that does not chain onto the last committed one is not enough to halt: the height
   * is fetched again from another node, and sync halts only when that node serves the same conflicting parent.
   */
  async #fetchVerifiedBlock(height: number): Promise<RawBlockRecord> {
    const first = await fetchSourcedRawBlock(this.#pool, height);
    if (this.#chainsOnLastCommitted(first.record)) {
      return first.record;
    }

    const second = await this.#refetchFromAnotherNode(first);
    if (this.#chainsOnLastCommitted(second.record)) {
      this.#logger.error({
        event: "CHAIN_CONTINUITY_NODE_DISAGREED",
        height,
        node: first.node,
        confirmingNode: second.node,
        rejectedParentHash: parentHashOf(first.record),
        expectedParentHash: this.#lastHashHex()
      });
      return second.record;
    }

    if (parentHashOf(first.record) !== parentHashOf(second.record)) {
      throw new Error(`RPC nodes ${first.node} and ${second.node} disagree on the parent of height ${height}; refetching`);
    }
    this.#haltOnBrokenContinuity([first.node, second.node], first.record);
  }

  async #refetchFromAnotherNode(first: SourcedRawBlockRecord): Promise<SourcedRawBlockRecord> {
    try {
      return await fetchSourcedRawBlock(this.#pool, first.record.height, { excludeNode: first.node });
    } catch (error) {
      if (error instanceof NoOtherRpcNodeError) {
        this.#haltOnBrokenContinuity([first.node], first.record);
      }
      throw error;
    }
  }

  #haltOnBrokenContinuity(nodes: string[], record: RawBlockRecord): never {
    this.#logger.error({
      event: "CHAIN_CONTINUITY_BROKEN",
      height: record.height,
      nodes,
      expectedParentHash: this.#lastHashHex(),
      actualParentHash: parentHashOf(record)
    });
    throw new ChainContinuityError(`Parent hash mismatch at height ${record.height}; halting sync`);
  }

  #chainsOnLastCommitted(record: RawBlockRecord): boolean {
    const parentHash = parentHashOf(record);
    return !this.#lastHash || !parentHash || parentHash === this.#lastHashHex();
  }

  #lastHashHex(): string | null {
    return this.#lastHash?.toString("hex") ?? null;
  }

  /**
   * `resumed` distinguishes continuing from an existing sync checkpoint from a fresh forward start, which
   * gates whether the one-time genesis seed runs. Either way the parent-hash chain is seeded from the block
   * just below the start when the database has it, so a sync taking over from a backfill verifies its
   * first block against the backfill's last one.
   */
  async #resolveStartHeight(): Promise<{ height: number; resumed: boolean }> {
    const [state] = await this.#db.select().from(IndexerState).where(eq(IndexerState.stream, SYNC_STREAM));
    const height = state ? state.lastHeight + 1 : this.#config.SYNC_START_HEIGHT ?? (await this.#pool.getTipHeight());

    const [previousBlock] = await this.#db
      .select()
      .from(Blocks)
      .where(eq(Blocks.height, height - 1));
    this.#lastHash = previousBlock?.hash ?? null;
    if (previousBlock) {
      this.#lag.recordCommitted(previousBlock.height, previousBlock.datetime);
    }

    return { height, resumed: state !== undefined };
  }
}

/** The RPC renders hashes as upper-case hex and a committed hash renders lower-case, so both sides compare lower-cased. */
function parentHashOf(record: RawBlockRecord): string | null {
  return record.block.block.header.last_block_id?.hash.toLowerCase() || null;
}
