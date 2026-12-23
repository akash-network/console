import { and, eq, gt, isNull, lte, sql } from "drizzle-orm";
import chunk from "lodash/chunk";
import { inject, singleton } from "tsyringe";

import { BlockEvents, EventTypes, IbcTransfers, IndexerState, NetworkState, Transactions } from "@src/db/schema";
import { decodeEventLog } from "@src/events/event-log-codec";
import { isEventLogIndexedThrough } from "@src/events/event-log-reach";
import type { SettledIbcTransfer, StartedIbcTransfer } from "@src/ibc/ibc-transfer-events";
import { IBC_TRANSFER_EVENT_TYPES, readIbcTransferChanges } from "@src/ibc/ibc-transfer-events";
import { advanceCheckpoint } from "@src/pipeline/checkpoint";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";

export const IBC_TRANSFERS_STREAM = "ibc-transfers";
/** A first run reads the whole chain, so it commits in steps that each stay far under the writer statement timeout. */
export const FOLD_BATCH_BLOCKS = 20_000;
/** Postgres takes at most 65,535 parameters in a statement. */
const ROWS_PER_STATEMENT = 5_000;

interface Position {
  height: number;
  txIndex: number;
}

type Started = StartedIbcTransfer & Position;
type Settled = SettledIbcTransfer & Position;

/** Folds the stored events into one row per token transfer with another chain, up to the last aggregated block, below which no block is missing. */
@singleton()
export class IbcTransfersJob {
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("IBC_TRANSFERS");
  }

  async run(signal: AbortSignal, batchBlocks = FOLD_BATCH_BLOCKS): Promise<void> {
    const targetHeight = await this.#readAggregatedHeight();
    const startHeight = await this.#readFoldedHeight();
    let foldedHeight = startHeight;
    let transfers = 0;

    while (foldedHeight < targetHeight) {
      signal.throwIfAborted();
      const toHeight = Math.min(foldedHeight + batchBlocks, targetHeight);
      const batchTransfers = await this.#fold(foldedHeight, toHeight);
      if (batchTransfers === null) {
        this.#logger.info({ event: "IBC_TRANSFERS_WAITING_FOR_EVENTS", fromHeight: startHeight, stoppedAtHeight: foldedHeight, transfers });
        return;
      }
      transfers += batchTransfers;
      foldedHeight = toHeight;
    }

    this.#logger.info({ event: "IBC_TRANSFERS_FOLDED", fromHeight: startHeight, toHeight: foldedHeight, transfers });
  }

  /** Returns null, folding nothing, while a replay has yet to rebuild the events up to this height. */
  async #fold(afterHeight: number, toHeight: number): Promise<number | null> {
    return await this.#db.transaction(async tx => {
      if (!(await isEventLogIndexedThrough(tx, toHeight))) return null;

      const { started, settled } = await readChanges(tx, afterHeight, toHeight);
      const feePayers = await readFeePayers(tx, [...started, ...settled]);
      for (const rows of chunk(started, ROWS_PER_STATEMENT)) await insertStarted(tx, rows, feePayers);
      for (const rows of chunk(settled, ROWS_PER_STATEMENT)) await settle(tx, rows, feePayers);
      await advanceCheckpoint(tx, IBC_TRANSFERS_STREAM, toHeight);

      return started.length;
    });
  }

  async #readAggregatedHeight(): Promise<number> {
    const [state] = await this.#db.select({ height: NetworkState.lastAggregatedHeight }).from(NetworkState);
    return state?.height ?? 0;
  }

  async #readFoldedHeight(): Promise<number> {
    const [state] = await this.#db.select({ height: IndexerState.lastHeight }).from(IndexerState).where(eq(IndexerState.stream, IBC_TRANSFERS_STREAM));
    return state?.height ?? 0;
  }
}

/** The concatenation keeps the planner off the index on `type_ids`, which it would read for the whole chain on every batch. */
async function readChanges(tx: ChainTransaction, afterHeight: number, toHeight: number): Promise<{ started: Started[]; settled: Settled[] }> {
  const typeIds = await tx
    .select({ id: EventTypes.id })
    .from(EventTypes)
    .where(sql`${EventTypes.type} = ANY(${sql.param(IBC_TRANSFER_EVENT_TYPES)})`);
  const logs = await tx
    .select({ height: BlockEvents.height, events: BlockEvents.events })
    .from(BlockEvents)
    .where(
      and(
        gt(BlockEvents.height, afterHeight),
        lte(BlockEvents.height, toHeight),
        sql`(${BlockEvents.typeIds} || '{}') && ${sql.param(typeIds.map(({ id }) => id))}::integer[]`
      )
    )
    .orderBy(BlockEvents.height);

  const changes = logs.flatMap(({ height, events }) =>
    decodeEventLog(events).transactions.map(({ index: txIndex, events }) => ({ position: { height, txIndex }, ...readIbcTransferChanges(events) }))
  );

  return {
    started: changes.flatMap(({ position, started }) => started.map(transfer => ({ ...transfer, ...position }))),
    settled: changes.flatMap(({ position, settled }) => settled.map(transfer => ({ ...transfer, ...position })))
  };
}

/** Who brought a packet over is whoever paid for its transaction: the first signer, unless it names another payer. */
async function readFeePayers(tx: ChainTransaction, positions: Position[]): Promise<Map<string, string | null>> {
  const rows = await tx.execute<{ height: string; index: number; fee_payer: string | null }>(sql`
    SELECT ${Transactions.height} AS height, ${Transactions.index} AS index, COALESCE(${Transactions.feePayer}, ${Transactions.signers} -> 0 ->> 'address') AS fee_payer
    FROM (
      SELECT DISTINCT * FROM unnest(${sql.param(positions.map(({ height }) => height))}::bigint[], ${sql.param(positions.map(({ txIndex }) => txIndex))}::integer[]) AS found(height, index)
    ) found
    JOIN ${Transactions} ON ${Transactions.height} = found.height AND ${Transactions.index} = found.index
  `);

  return new Map(rows.map(({ height, index, fee_payer: feePayer }) => [positionKey({ height: Number(height), txIndex: index }), feePayer]));
}

async function insertStarted(tx: ChainTransaction, rows: Started[], feePayers: Map<string, string | null>): Promise<void> {
  await tx
    .insert(IbcTransfers)
    .values(
      rows.map(transfer => ({
        ...transfer,
        relayer: transfer.outcome === null ? null : feePayers.get(positionKey(transfer)) ?? null,
        settledHeight: transfer.outcome === null ? null : transfer.height
      }))
    )
    .onConflictDoNothing();
}

/** Only the first settlement counts, and the chain has none for a transfer that started before the indexed blocks. */
async function settle(tx: ChainTransaction, rows: Settled[], feePayers: Map<string, string | null>): Promise<void> {
  const firstSettlements = new Map([...rows].reverse().map(transfer => [`${transfer.channel}/${transfer.sequence}`, transfer]));
  const settlements = [...firstSettlements.values()].map(
    ({ channel, sequence, outcome, ...position }) =>
      sql`(${channel}::integer, ${sequence}::bigint, ${outcome}::text, ${feePayers.get(positionKey(position)) ?? null}::text, ${position.height}::bigint)`
  );

  await tx
    .update(IbcTransfers)
    .set({ outcome: sql`settled.outcome::cosmos.ibc_transfer_outcome`, relayer: sql`settled.relayer`, settledHeight: sql`settled.height` })
    .from(sql`(VALUES ${sql.join(settlements, sql`, `)}) AS settled(channel, sequence, outcome, relayer, height)`)
    .where(
      and(
        eq(IbcTransfers.direction, "out"),
        eq(IbcTransfers.channel, sql`settled.channel`),
        eq(IbcTransfers.sequence, sql`settled.sequence`),
        isNull(IbcTransfers.outcome)
      )
    );
}

function positionKey({ height, txIndex }: Position) {
  return `${height}/${txIndex}`;
}
