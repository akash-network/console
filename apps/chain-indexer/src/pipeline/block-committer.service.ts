import { and, between, eq, isNull, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { AkashBlockChanges } from "@src/akash/akash-changes";
import { collectAkashAddresses, isProviderRegistryChange } from "@src/akash/akash-changes";
import { deriveAkashChanges } from "@src/akash/akash-deriver";
import { AkashWriter } from "@src/akash/akash-writer.service";
import { ProviderWriter } from "@src/akash/provider-writer.service";
import type { ActMigrationOutcome, ActMigrationSegment } from "@src/bme/act-migration.service";
import { ActMigrationService } from "@src/bme/act-migration.service";
import type { BmeBlockChanges } from "@src/bme/bme-deriver";
import { collectBmeAddresses, deriveBmeChanges } from "@src/bme/bme-deriver";
import { deriveBmeSupplyDelta } from "@src/bme/bme-supply-deriver";
import { BmeSupplyWriter } from "@src/bme/bme-supply-writer.service";
import { BmeWriter } from "@src/bme/bme-writer.service";
import type { EnvConfig } from "@src/config/env.config";
import { BulkInserter } from "@src/db/bulk-inserter.service";
import { allowIdleInTransaction } from "@src/db/lift-writer-timeouts";
import { AccountTxs, Blocks, IndexerState, MessageDeadLetters, Messages, MessageTypes, Transactions } from "@src/db/schema";
import { TypeInterner } from "@src/db/type-interner";
import { EventsWriter } from "@src/events/events-writer.service";
import { balanceSnapshotHeightOf } from "@src/genesis/balance-snapshot";
import type { GovChanges } from "@src/gov/gov-deriver";
import { collectGovAddresses, deriveGovChanges } from "@src/gov/gov-deriver";
import { GovWriter } from "@src/gov/gov-writer.service";
import { NetworkStatsWriter } from "@src/network/network-stats-writer.service";
import { AccountInterner, requireAccountId } from "@src/pipeline/balance/account-interner.service";
import type { DerivedAccountTx } from "@src/pipeline/balance/account-tx-deriver";
import { deriveAccountTxs } from "@src/pipeline/balance/account-tx-deriver";
import type { DerivedBalanceChange } from "@src/pipeline/balance/balance-deriver";
import { deriveBalanceChanges } from "@src/pipeline/balance/balance-deriver";
import type { ResolvedBalanceChange } from "@src/pipeline/balance/balance-writer.service";
import { BalanceWriter } from "@src/pipeline/balance/balance-writer.service";
import { buildModuleAddressRegistry } from "@src/pipeline/balance/module-address-registry";
import { advanceCheckpoint } from "@src/pipeline/checkpoint";
import type { DecodedBlock, MessageDecodeFailure } from "@src/pipeline/decoded-block";
import { readModulesUnderReplay } from "@src/pipeline/module-replay/replay-markers";
import type { ReplayableModule } from "@src/pipeline/modules";
import { REPLAY_HANDOFF_LOCK_KEY } from "@src/pipeline/modules";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { BlockSignaturesWriter } from "@src/signatures/block-signatures-writer.service";
import type { SinkBlockChanges } from "@src/sink/sink-deriver";
import { collectSinkAddresses, deriveSinkChanges } from "@src/sink/sink-deriver";
import { SinkWriter } from "@src/sink/sink-writer.service";
import type { StakeChangeBlockChanges } from "@src/staking/stake-change-deriver";
import { collectStakeChangeAddresses, deriveStakeChanges } from "@src/staking/stake-change-deriver";
import { StakeChangeWriter } from "@src/staking/stake-change-writer.service";
import type { StakingUnbondingBlockChanges } from "@src/staking/staking-unbonding-deriver";
import { collectStakingUnbondingAddresses, deriveStakingUnbondings } from "@src/staking/staking-unbonding-deriver";
import { StakingUnbondingWriter } from "@src/staking/staking-unbonding-writer.service";
import { deriveValidatorPowerDays } from "@src/staking/validator-power";
import { ValidatorPowerWriter } from "@src/staking/validator-power-writer.service";

export const SYNC_STREAM = "sync";

export interface CommitOptions {
  stream: string;
  /** Restricts the commit to these modules' writers (a module replay); the core tables and every other module are untouched. */
  modules?: ReadonlySet<ReplayableModule>;
}

export interface CommitResult {
  /** Modules a full commit left to an in-progress replay. */
  modulesSkipped: ReplayableModule[];
}

export interface HandoffTailInput {
  stream: string;
  modules: ReadonlySet<ReplayableModule>;
  nextHeight: number;
  endWithoutSync?: number;
  maxBlocks: number;
  loadBlocks: (fromHeight: number, toHeight: number) => Promise<DecodedBlock[]>;
}

export interface HandoffTailResult {
  completed: boolean;
  lastReplayedHeight: number;
}

interface AppliedMigrationSegment {
  segment: ActMigrationSegment;
  outcome: ActMigrationOutcome | null;
}

interface SegmentOutcome extends CommitResult {
  persistedDeadLetters: ReadonlyArray<{ typeUrl: string }>;
  migrationOutcome: ActMigrationOutcome | null;
  akashWritten: boolean;
}

function countByTypeUrl(messages: ReadonlyArray<{ typeUrl: string }>): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const message of messages) {
    counts[message.typeUrl] = (counts[message.typeUrl] ?? 0) + 1;
  }

  return counts;
}

function messageCoordKey(row: { height: number; txIndex: number; index: number }): string {
  return `${row.height}:${row.txIndex}:${row.index}`;
}

@singleton()
export class BlockCommitterService {
  readonly #db: ChainDatabase;
  readonly #bulkInserter: BulkInserter;
  readonly #interner: AccountInterner;
  readonly #balanceWriter: BalanceWriter;
  readonly #govWriter: GovWriter;
  readonly #akashWriter: AkashWriter;
  readonly #providerWriter: ProviderWriter;
  readonly #bmeWriter: BmeWriter;
  readonly #bmeSupplyWriter: BmeSupplyWriter;
  readonly #sinkWriter: SinkWriter;
  readonly #stakingUnbondingWriter: StakingUnbondingWriter;
  readonly #stakeChangeWriter: StakeChangeWriter;
  readonly #validatorPowerWriter: ValidatorPowerWriter;
  readonly #networkStatsWriter: NetworkStatsWriter;
  readonly #actMigration: ActMigrationService;
  readonly #logger: LoggerService;
  readonly #eventsWriter: EventsWriter;
  readonly #signaturesWriter: BlockSignaturesWriter;
  readonly #moduleRegistry = buildModuleAddressRegistry();
  readonly #balanceSnapshotHeight: number;
  readonly #messageTypes: TypeInterner;
  /** The replay markers the last full commit read under the handoff lock; the next one plans with them, and its own locked read retries a plan they got wrong. */
  #modulesUnderReplayHint: ReplayableModule[] | null = null;

  constructor(
    @inject(CHAIN_DB) db: ChainDatabase,
    @inject(BulkInserter) bulkInserter: BulkInserter,
    @inject(AccountInterner) interner: AccountInterner,
    @inject(BalanceWriter) balanceWriter: BalanceWriter,
    @inject(GovWriter) govWriter: GovWriter,
    @inject(AkashWriter) akashWriter: AkashWriter,
    @inject(ProviderWriter) providerWriter: ProviderWriter,
    @inject(BmeWriter) bmeWriter: BmeWriter,
    @inject(BmeSupplyWriter) bmeSupplyWriter: BmeSupplyWriter,
    @inject(SinkWriter) sinkWriter: SinkWriter,
    @inject(StakingUnbondingWriter) stakingUnbondingWriter: StakingUnbondingWriter,
    @inject(StakeChangeWriter) stakeChangeWriter: StakeChangeWriter,
    @inject(ValidatorPowerWriter) validatorPowerWriter: ValidatorPowerWriter,
    @inject(EventsWriter) eventsWriter: EventsWriter,
    @inject(BlockSignaturesWriter) signaturesWriter: BlockSignaturesWriter,
    @inject(NetworkStatsWriter) networkStatsWriter: NetworkStatsWriter,
    @inject(ActMigrationService) actMigration: ActMigrationService,
    @inject(APP_CONFIG) config: EnvConfig,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#db = db;
    this.#bulkInserter = bulkInserter;
    this.#interner = interner;
    this.#balanceWriter = balanceWriter;
    this.#govWriter = govWriter;
    this.#akashWriter = akashWriter;
    this.#providerWriter = providerWriter;
    this.#bmeWriter = bmeWriter;
    this.#bmeSupplyWriter = bmeSupplyWriter;
    this.#sinkWriter = sinkWriter;
    this.#stakingUnbondingWriter = stakingUnbondingWriter;
    this.#stakeChangeWriter = stakeChangeWriter;
    this.#validatorPowerWriter = validatorPowerWriter;
    this.#eventsWriter = eventsWriter;
    this.#signaturesWriter = signaturesWriter;
    this.#messageTypes = new TypeInterner(db, MessageTypes);
    this.#networkStatsWriter = networkStatsWriter;
    this.#actMigration = actMigration;
    this.#balanceSnapshotHeight = balanceSnapshotHeightOf(config.NETWORK) ?? 0;
    this.#logger = logger;
    this.#logger.setContext("COMMITTER");
  }

  /** The balance snapshot is the chain's state after its block, so it already holds that block's movements and every earlier one. */
  #isAfterBalanceSnapshot(block: DecodedBlock): boolean {
    return block.height > this.#balanceSnapshotHeight;
  }

  async commit(block: DecodedBlock): Promise<CommitResult> {
    return await this.commitBatch([block], { stream: SYNC_STREAM });
  }

  /**
   * Commits contiguous blocks and the checkpoint advance in one transaction, so the checkpoint
   * never points past uncommitted data. Inserts are conflict-ignoring and the checkpoint only
   * moves forward, so concurrent writers on the same stream (e.g. two pods overlapping during a
   * rolling deploy) duplicate work but cannot corrupt data or regress the checkpoint.
   *
   * A pending ACT denom migration splits the batch at its trigger block: the conversion commits in
   * the same transaction as that block, so later blocks' settlements run against converted state.
   */
  async commitBatch(blocks: DecodedBlock[], options: CommitOptions): Promise<CommitResult> {
    if (blocks.length === 0) {
      return { modulesSkipped: [] };
    }

    this.#verifyContiguous(blocks);

    const replayModules = options.modules ?? null;
    const akashExpected = replayModules ? replayModules.has("akash") : !(await this.#expectedModulesUnderReplay()).includes("akash");
    const segments = akashExpected ? await this.#actMigration.segment(blocks) : null;
    const groups = segments ? segments.map(segment => segment.blocks) : [blocks];

    let result: CommitResult = { modulesSkipped: [] };
    for (const [index, group] of groups.entries()) {
      const segment = segments?.[index] ?? null;
      const outcome = await this.#commitSegment(group, options, segment, replayModules);
      if (segment && outcome.akashWritten) {
        this.#actMigration.markCommitted(segment, outcome.migrationOutcome);
      }
      result = { modulesSkipped: outcome.modulesSkipped };
    }

    return result;
  }

  /** Sync cannot commit while this transaction holds the handoff lock, so the blocks between the replay and sync's checkpoint are written here and the marker comes off with no gap and no overlap. */
  async commitHandoffTail(input: HandoffTailInput): Promise<HandoffTailResult> {
    const lastReplayedHeight = input.nextHeight - 1;
    const applied: AppliedMigrationSegment[] = [];

    const result = await this.#db.transaction(async tx => {
      await allowIdleInTransaction(tx);
      await tx.execute(sql.raw(`SELECT pg_advisory_xact_lock(${REPLAY_HANDOFF_LOCK_KEY})`));
      const [sync] = await tx.select().from(IndexerState).where(eq(IndexerState.stream, SYNC_STREAM));
      const tailEnd = sync?.lastHeight ?? input.endWithoutSync ?? lastReplayedHeight;
      if (tailEnd < lastReplayedHeight || tailEnd - lastReplayedHeight > input.maxBlocks) {
        return { completed: false, lastReplayedHeight };
      }

      if (tailEnd > lastReplayedHeight) {
        applied.push(...(await this.#writeTail(tx, input, tailEnd)));
      }
      if (input.modules.has("provider")) {
        await this.#networkStatsWriter.refreshProviderCount(tx);
      }
      await tx.delete(IndexerState).where(eq(IndexerState.stream, input.stream));

      return { completed: true, lastReplayedHeight: tailEnd };
    });

    for (const { segment, outcome } of applied) {
      this.#actMigration.markCommitted(segment, outcome);
    }

    return result;
  }

  async #writeTail(tx: ChainTransaction, input: HandoffTailInput, tailEnd: number): Promise<AppliedMigrationSegment[]> {
    const blocks = await input.loadBlocks(input.nextHeight, tailEnd);
    this.#verifyTailCoversRange(blocks, input.nextHeight, tailEnd);

    const segments = input.modules.has("akash") ? await this.#actMigration.segment(blocks) : null;
    const groups = segments ? segments.map(segment => segment.blocks) : [blocks];
    const applied: AppliedMigrationSegment[] = [];

    for (const [index, group] of groups.entries()) {
      const segment = segments?.[index] ?? null;
      const outcome = await this.#commitSegment(group, { stream: input.stream, modules: input.modules }, segment, input.modules, tx);
      if (segment && outcome.akashWritten) {
        applied.push({ segment, outcome: outcome.migrationOutcome });
      }
    }

    return applied;
  }

  #verifyTailCoversRange(blocks: DecodedBlock[], fromHeight: number, toHeight: number): void {
    if (blocks.length !== toHeight - fromHeight + 1 || blocks[0].height !== fromHeight) {
      throw new Error(`The handoff tail must cover ${fromHeight}-${toHeight}`);
    }
    this.#verifyContiguous(blocks);
  }

  /** Inside a handoff tail the rows join the tail's transaction and the replay marker is left for the tail to remove. */
  async #commitSegment(
    blocks: DecodedBlock[],
    options: CommitOptions,
    segment: ActMigrationSegment | null,
    replayModules: ReadonlySet<ReplayableModule> | null,
    handoffTail?: ChainTransaction
  ): Promise<SegmentOutcome> {
    const includeCore = replayModules === null;
    const typeIds = includeCore ? await this.#internMessageTypes(blocks) : new Map<string, number>();
    const eventTypeIds = includeCore || replayModules?.has("events") ? await this.#eventsWriter.internTypes(blocks) : new Map<string, number>();
    const signatureRows = includeCore || replayModules?.has("signatures") ? await this.#signaturesWriter.prepare(blocks) : [];

    const blockRows = blocks.map(block => ({
      height: block.height,
      datetime: block.datetime,
      hash: block.hash,
      parentHash: block.parentHash,
      proposerAddress: block.proposerAddress,
      txCount: block.transactions.length
    }));

    const transactionRows = blocks.flatMap(block =>
      block.transactions.map(tx => ({
        height: block.height,
        index: tx.index,
        hash: tx.hash,
        code: tx.code,
        gasUsed: tx.gasUsed,
        gasWanted: tx.gasWanted,
        fee: tx.fee,
        feePayer: tx.feePayer,
        feeGranter: tx.feeGranter,
        memo: tx.memo,
        timeoutHeight: tx.timeoutHeight,
        signers: tx.signers,
        codespace: tx.codespace,
        errorLog: tx.errorLog
      }))
    );

    const messageRows = blocks.flatMap(block =>
      block.transactions.flatMap(tx =>
        tx.messages.map(message => ({
          height: block.height,
          txIndex: tx.index,
          index: message.index,
          typeId: typeIds.get(message.typeUrl) as number,
          body: message.body
        }))
      )
    );

    const deadLetteredMessages = blocks.flatMap(block =>
      block.transactions.flatMap(tx =>
        tx.messages.flatMap(message =>
          message.decodeFailure
            ? [{ height: block.height, txIndex: tx.index, index: message.index, typeUrl: message.typeUrl, failure: message.decodeFailure }]
            : []
        )
      )
    );

    const balanceChanges = blocks.filter(block => this.#isAfterBalanceSnapshot(block)).flatMap(block => deriveBalanceChanges(block, this.#moduleRegistry));
    const accountTxs = blocks.flatMap(block => deriveAccountTxs(block));
    const akashChanges = blocks.map(block => deriveAkashChanges(block));
    const bmeChanges = blocks.map(block => deriveBmeChanges(block));
    const bmeSupplyDeltas = blocks.flatMap((block, index) => deriveBmeSupplyDelta(block, bmeChanges[index].changes) ?? []);
    const sinkChanges = blocks.map(block => deriveSinkChanges(block));
    const stakingUnbondings = blocks.map(block => deriveStakingUnbondings(block));
    const stakeChanges = blocks.map(block => deriveStakeChanges(block));
    const govChanges = blocks.map(block => deriveGovChanges(block));
    const accountIds = await this.#internAccounts(
      balanceChanges,
      accountTxs,
      akashChanges,
      bmeChanges,
      sinkChanges,
      stakingUnbondings,
      stakeChanges,
      govChanges
    );
    const balanceIntents = this.#resolveBalanceChanges(balanceChanges, accountIds);
    const accountTxRows = this.#resolveAccountTxs(accountTxs, accountIds);

    const lastHeight = blocks[blocks.length - 1].height;

    const writeSegment = async (tx: ChainTransaction): Promise<SegmentOutcome> => {
      if (includeCore) {
        await tx.execute(sql.raw(`SELECT pg_advisory_xact_lock(${REPLAY_HANDOFF_LOCK_KEY})`));
      }
      const modulesSkipped = includeCore ? await this.#modulesUnderReplay(tx) : [];
      if (includeCore) {
        this.#modulesUnderReplayHint = modulesSkipped;
      }
      const writes = (module: ReplayableModule) => (replayModules ? replayModules.has(module) : !modulesSkipped.includes(module));
      if (writes("akash") && includeCore && segment === null) {
        throw new Error(`Module replay handoff raced the commit of ${blocks[0].height}-${lastHeight}; retrying`);
      }

      let persisted: ReadonlyArray<(typeof deadLetteredMessages)[number]> = [];
      if (includeCore) {
        await this.#bulkInserter.insert(tx, Blocks, blockRows);
        await this.#bulkInserter.insert(tx, Transactions, transactionRows);
        await this.#upsertMessages(tx, messageRows);
        persisted = await this.#replaceDeadLetters(tx, blocks[0].height, lastHeight, deadLetteredMessages, typeIds);
      }

      if (writes("balance")) {
        await this.#balanceWriter.write(tx, balanceIntents);
        await this.#bulkInserter.insert(tx, AccountTxs, accountTxRows);
      }
      if (writes("gov")) {
        await this.#govWriter.write(tx, govChanges, accountIds);
      }

      if (writes("provider")) {
        await this.#providerWriter.write(tx, akashChanges, accountIds);
      }
      let migrationOutcome: ActMigrationOutcome | null = null;
      const akashWritten = writes("akash");
      if (akashWritten) {
        const { networkDeltas } = await this.#akashWriter.write(tx, akashChanges, accountIds);
        await this.#networkStatsWriter.write(tx, blocks, networkDeltas, {
          providerCountFrozen: modulesSkipped.includes("provider"),
          providersChanged: akashChanges.some(block => block.changes.some(isProviderRegistryChange))
        });
        migrationOutcome = segment ? await this.#actMigration.applySegment(tx, segment) : null;
        if (migrationOutcome) {
          await this.#networkStatsWriter.resyncActive(tx);
        }
      } else if (writes("provider")) {
        this.#networkStatsWriter.forgetProviderCount();
      }
      if (writes("bme")) {
        await this.#bmeWriter.write(tx, bmeChanges, accountIds);
        await this.#bmeSupplyWriter.write(tx, bmeSupplyDeltas);
      }
      if (writes("sink")) {
        await this.#sinkWriter.write(tx, sinkChanges, accountIds);
      }
      if (writes("staking")) {
        await this.#stakingUnbondingWriter.write(tx, stakingUnbondings, accountIds);
        await this.#stakeChangeWriter.write(tx, stakeChanges, accountIds);
        await this.#validatorPowerWriter.write(tx, deriveValidatorPowerDays(blocks));
      }
      if (writes("events")) {
        await this.#eventsWriter.write(tx, blocks, eventTypeIds);
      }
      if (writes("signatures")) {
        await this.#signaturesWriter.write(tx, signatureRows);
      }

      if (!handoffTail) {
        await advanceCheckpoint(tx, options.stream, lastHeight);
      }

      return { persistedDeadLetters: persisted, migrationOutcome, akashWritten, modulesSkipped };
    };
    const outcome = handoffTail ? await writeSegment(handoffTail) : await this.#db.transaction(writeSegment);

    if (outcome.persistedDeadLetters.length > 0) {
      this.#logger.error({
        event: "MESSAGES_DEAD_LETTERED",
        stream: options.stream,
        count: outcome.persistedDeadLetters.length,
        byType: countByTypeUrl(outcome.persistedDeadLetters),
        fromHeight: blocks[0].height,
        toHeight: lastHeight
      });
    }

    return outcome;
  }

  async #modulesUnderReplay(executor: ChainDatabase | ChainTransaction): Promise<ReplayableModule[]> {
    return await readModulesUnderReplay(executor);
  }

  async #expectedModulesUnderReplay(): Promise<ReplayableModule[]> {
    return this.#modulesUnderReplayHint ?? (await this.#modulesUnderReplay(this.#db));
  }

  /**
   * Range-delete, then insert only for messages whose body is still null after the upsert. A writer
   * with a stale type catalog can still fail to decode a message another writer already healed; without
   * this check it would put a phantom dead-letter row back and fire MESSAGES_DEAD_LETTERED.
   */
  async #replaceDeadLetters(
    tx: ChainTransaction,
    fromHeight: number,
    toHeight: number,
    deadLetteredMessages: ReadonlyArray<{
      height: number;
      txIndex: number;
      index: number;
      typeUrl: string;
      failure: MessageDecodeFailure;
    }>,
    typeIds: ReadonlyMap<string, number>
  ): Promise<typeof deadLetteredMessages> {
    await tx.delete(MessageDeadLetters).where(between(MessageDeadLetters.height, fromHeight, toHeight));

    if (deadLetteredMessages.length === 0) {
      return [];
    }

    const nullBodies = await tx
      .select({ height: Messages.height, txIndex: Messages.txIndex, index: Messages.index })
      .from(Messages)
      .where(and(between(Messages.height, fromHeight, toHeight), isNull(Messages.body)));
    const nullKeys = new Set(nullBodies.map(row => messageCoordKey(row)));
    const persisted = deadLetteredMessages.filter(message => nullKeys.has(messageCoordKey(message)));

    await this.#bulkInserter.insert(
      tx,
      MessageDeadLetters,
      persisted.map(message => ({
        height: message.height,
        txIndex: message.txIndex,
        index: message.index,
        typeId: typeIds.get(message.typeUrl) as number,
        raw: Buffer.from(message.failure.raw),
        error: message.failure.error
      }))
    );

    return persisted;
  }

  /**
   * Conflicting rows only get their body updated when it was null and the new decode produced one,
   * so replaying a range after registering a previously unknown type heals the dead-lettered rows
   * while normal re-commits stay write-free.
   */
  async #upsertMessages(tx: ChainTransaction, rows: (typeof Messages.$inferInsert)[]): Promise<void> {
    await this.#bulkInserter.insert(tx, Messages, rows, {
      onConflict: sql`ON CONFLICT (height, tx_index, index) DO UPDATE SET body = excluded.body WHERE ${Messages.body} IS NULL AND excluded.body IS NOT NULL`
    });
  }

  /** The checkpoint advances to the batch's last height, which is only correct when the batch has no gaps or reordering. */
  #verifyContiguous(blocks: DecodedBlock[]): void {
    const baseHeight = blocks[0].height;

    blocks.forEach((block, index) => {
      const expectedHeight = baseHeight + index;

      if (block.height !== expectedHeight) {
        throw new Error(`Non-contiguous batch: expected height ${expectedHeight} at position ${index}, got ${block.height}`);
      }
    });
  }

  /**
   * Interns every address the batch touches — spenders, receivers, correlated counterparties, tx signers,
   * the deployment owners/providers/depositors of the akash changes, the parties of the bme changes, the sink transfer owners, the unbonding delegators, and the delegators and validators of the stake changes —
   * on the base connection before the commit transaction, so the derived rows can reference their
   * account ids by foreign key.
   */
  async #internAccounts(
    balanceChanges: DerivedBalanceChange[],
    accountTxs: DerivedAccountTx[],
    akashChanges: AkashBlockChanges[],
    bmeChanges: BmeBlockChanges[],
    sinkChanges: SinkBlockChanges[],
    stakingUnbondings: StakingUnbondingBlockChanges[],
    stakeChanges: StakeChangeBlockChanges[],
    govChanges: GovChanges[]
  ): Promise<Map<string, number>> {
    const addresses = new Set<string>();

    for (const change of balanceChanges) {
      addresses.add(change.address);
      if (change.counterpartyAddress) {
        addresses.add(change.counterpartyAddress);
      }
    }
    for (const row of accountTxs) {
      addresses.add(row.address);
    }
    for (const address of collectAkashAddresses(akashChanges)) {
      addresses.add(address);
    }
    for (const address of collectBmeAddresses(bmeChanges)) {
      addresses.add(address);
    }
    for (const address of collectSinkAddresses(sinkChanges)) {
      addresses.add(address);
    }
    for (const address of collectStakingUnbondingAddresses(stakingUnbondings)) {
      addresses.add(address);
    }
    for (const address of collectStakeChangeAddresses(stakeChanges)) {
      addresses.add(address);
    }
    for (const address of collectGovAddresses(govChanges)) {
      addresses.add(address);
    }

    return this.#interner.resolve(addresses);
  }

  #resolveBalanceChanges(changes: DerivedBalanceChange[], accountIds: Map<string, number>): ResolvedBalanceChange[] {
    return changes.map(change => ({
      accountId: requireAccountId(accountIds, change.address),
      counterpartyAccountId: change.counterpartyAddress ? accountIds.get(change.counterpartyAddress) ?? null : null,
      denom: change.denom,
      delta: change.delta,
      reason: change.reason,
      height: change.height,
      txIndex: change.txIndex,
      eventIndex: change.eventIndex
    }));
  }

  #resolveAccountTxs(rows: DerivedAccountTx[], accountIds: Map<string, number>): (typeof AccountTxs.$inferInsert)[] {
    return rows.map(row => ({ accountId: requireAccountId(accountIds, row.address), height: row.height, txIndex: row.txIndex, roles: row.roles }));
  }

  async #internMessageTypes(blocks: DecodedBlock[]): Promise<ReadonlyMap<string, number>> {
    return await this.#messageTypes.intern(blocks.flatMap(block => block.transactions.flatMap(tx => tx.messages.map(message => message.typeUrl))));
  }
}
