import { inject, singleton } from "tsyringe";

import { BulkInserter } from "@src/db/bulk-inserter.service";
import type { BlockEventLog } from "@src/db/schema";
import { BlockEvents, EventTypes } from "@src/db/schema";
import { TypeInterner } from "@src/db/type-interner";
import { encodeEventLog } from "@src/events/event-log-codec";
import type { ExplorerEvent } from "@src/events/explorer-events";
import type { DecodedBlock } from "@src/pipeline/decoded-block";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

/** Writes the explorer's event log: one row per block holding its own events and those of each transaction that has any. */
@singleton()
export class EventsWriter {
  readonly #bulkInserter: BulkInserter;
  readonly #types: TypeInterner;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(BulkInserter) bulkInserter: BulkInserter) {
    this.#bulkInserter = bulkInserter;
    this.#types = new TypeInterner(db, EventTypes);
  }

  /** Called before the commit transaction opens, for the reason given on {@link TypeInterner}. */
  async internTypes(blocks: DecodedBlock[]): Promise<ReadonlyMap<string, number>> {
    return await this.#types.intern(blocks.flatMap(eventsOf).map(event => event.type));
  }

  async write(tx: ChainTransaction, blocks: DecodedBlock[], typeIds: ReadonlyMap<string, number>): Promise<void> {
    const rows = blocks
      .map(block => ({ height: block.height, events: toEventLog(block), allEvents: eventsOf(block) }))
      .filter(row => row.allEvents.length > 0)
      .map(({ height, events, allEvents }) => ({ height, events: encodeEventLog(events), typeIds: distinctTypeIds(allEvents, typeIds) }));

    await this.#bulkInserter.insert(tx, BlockEvents, rows);
  }
}

function toEventLog(block: DecodedBlock): BlockEventLog {
  return {
    block: block.explorerBlockEvents,
    transactions: block.transactions
      .filter(transaction => transaction.explorerEvents.length > 0)
      .map(transaction => ({ index: transaction.index, events: transaction.explorerEvents }))
  };
}

function eventsOf(block: DecodedBlock): ExplorerEvent[] {
  return [...block.explorerBlockEvents, ...block.transactions.flatMap(transaction => transaction.explorerEvents)];
}

function distinctTypeIds(events: ExplorerEvent[], typeIds: ReadonlyMap<string, number>): number[] {
  return [...new Set(events.map(event => typeIds.get(event.type) as number))].sort((a, b) => a - b);
}
