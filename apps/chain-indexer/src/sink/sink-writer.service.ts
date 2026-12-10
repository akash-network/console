import { and, inArray } from "drizzle-orm";
import chunk from "lodash/chunk";
import { inject, singleton } from "tsyringe";

import { INSERT_CHUNK_SIZE } from "@src/db/insert-chunk-size";
import { insertChunked } from "@src/db/insert-chunked";
import { SinkTotalsSnapshots, SinkTransfers } from "@src/db/schema";
import { sqlExcluded } from "@src/db/sql-excluded";
import { requireAccountId } from "@src/pipeline/balance/account-interner.service";
import type { ChainTransaction } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import type { SinkBlockChanges, SinkTransferChange } from "@src/sink/sink-deriver";
import type { SinkTransferKey } from "@src/sink/sink-transfer-state";
import { applySinkTransferChange } from "@src/sink/sink-transfer-state";

type TransferRow = typeof SinkTransfers.$inferInsert;

const keyOf = (key: SinkTransferKey) => `${key.height}:${key.sequence}`;

/**
 * Persists the x/sink totals and transfers inside the block transaction. A block's totals are one conflict-ignoring
 * row, and each transfer folds only the events past the one its row last carried, so committing a block again changes nothing.
 */
@singleton()
export class SinkWriter {
  readonly #logger: LoggerService;

  constructor(@inject(LoggerService) logger: LoggerService) {
    this.#logger = logger;
    this.#logger.setContext("SINK_WRITER");
  }

  async write(tx: ChainTransaction, blocks: SinkBlockChanges[], accountIds: Map<string, number>): Promise<void> {
    for (const block of blocks) {
      for (const warning of block.warnings) {
        this.#logger.warn({ event: "SINK_EVENT_MALFORMED", warning });
      }
    }

    await insertChunked(
      tx,
      SinkTotalsSnapshots,
      blocks.flatMap(block => (block.totals ? [{ height: block.height, ...block.totals }] : []))
    );
    await this.#writeTransfers(tx, blocks, accountIds);
  }

  async #writeTransfers(tx: ChainTransaction, blocks: SinkBlockChanges[], accountIds: Map<string, number>): Promise<void> {
    const keys = blocks.flatMap(block => block.transferChanges.map(change => change.key));
    if (keys.length === 0) {
      return;
    }

    const transfers = await this.#readTransfers(tx, keys);
    const changed = new Map<string, TransferRow>();

    for (const block of blocks) {
      for (const change of block.transferChanges) {
        const key = keyOf(change.key);
        const current = transfers.get(key);
        if (current && !isPastLastChange(current, block.height, change.ordinal)) {
          continue;
        }

        const next = this.#fold(current, change, block.height, accountIds);
        if (next) {
          transfers.set(key, next);
          changed.set(key, next);
        }
      }
    }

    await this.#upsertTransfers(tx, [...changed.values()]);
  }

  #fold(current: TransferRow | undefined, change: SinkTransferChange, height: number, accountIds: Map<string, number>): TransferRow | null {
    if (change.kind === "created") {
      return {
        height: change.key.height,
        sequence: change.key.sequence,
        ownerAccountId: requireAccountId(accountIds, change.owner),
        recipient: change.recipient,
        amount: change.amount,
        status: "pending",
        hasVoidOrder: false,
        statusHeight: height,
        lastChangeHeight: height,
        lastChangeOrdinal: change.ordinal
      };
    }
    if (!current) {
      this.#logger.warn({ event: "SINK_TRANSFER_NOT_FOUND", height, change: change.kind, transfer: change.key });
      return null;
    }

    const next = applySinkTransferChange({ status: current.status, hasVoidOrder: current.hasVoidOrder ?? false }, change);
    return {
      ...current,
      ...next,
      statusHeight: next.status === current.status ? current.statusHeight : height,
      lastChangeHeight: height,
      lastChangeOrdinal: change.ordinal
    };
  }

  async #readTransfers(tx: ChainTransaction, keys: SinkTransferKey[]): Promise<Map<string, TransferRow>> {
    const wanted = new Set(keys.map(keyOf));
    const heights = [...new Set(keys.map(key => key.height))];
    const sequences = [...new Set(keys.map(key => key.sequence))];
    const transfers = new Map<string, TransferRow>();

    for (const heightChunk of chunk(heights, INSERT_CHUNK_SIZE)) {
      const rows = await tx
        .select()
        .from(SinkTransfers)
        .where(and(inArray(SinkTransfers.height, heightChunk), inArray(SinkTransfers.sequence, sequences)));
      for (const row of rows) {
        if (wanted.has(keyOf(row))) {
          transfers.set(keyOf(row), row);
        }
      }
    }
    return transfers;
  }

  async #upsertTransfers(tx: ChainTransaction, rows: TransferRow[]): Promise<void> {
    for (const rowChunk of chunk(rows, INSERT_CHUNK_SIZE)) {
      await tx
        .insert(SinkTransfers)
        .values(rowChunk)
        .onConflictDoUpdate({
          target: [SinkTransfers.height, SinkTransfers.sequence],
          set: {
            ownerAccountId: sqlExcluded("owner_account_id"),
            recipient: sqlExcluded("recipient"),
            amount: sqlExcluded("amount"),
            status: sqlExcluded("status"),
            hasVoidOrder: sqlExcluded("has_void_order"),
            statusHeight: sqlExcluded("status_height"),
            lastChangeHeight: sqlExcluded("last_change_height"),
            lastChangeOrdinal: sqlExcluded("last_change_ordinal")
          }
        });
    }
  }
}

function isPastLastChange(transfer: TransferRow, height: number, ordinal: number): boolean {
  return height > transfer.lastChangeHeight || (height === transfer.lastChangeHeight && ordinal > transfer.lastChangeOrdinal);
}
