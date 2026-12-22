import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { BulkInserter } from "@src/db/bulk-inserter.service";
import { BlockEvents, EventTypes } from "@src/db/schema";
import { decodeEventLog } from "@src/events/event-log-codec";
import { EventsWriter } from "@src/events/events-writer.service";
import type { ExplorerEvent } from "@src/events/explorer-events";
import type { DecodedBlock, DecodedTransaction } from "@src/pipeline/decoded-block";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe(EventsWriter.name, () => {
  it("stores a block's own events and each eventful transaction's events in order, in one row", async () => {
    const { writer, db } = await setup();
    const transfer = event(0, "transfer", [
      ["recipient", "akash1a"],
      ["recipient", "akash1b"]
    ]);
    const block = buildBlock(10, { blockEvents: [event(4, "slash", [["address", "akashvalcons1"]])], txEvents: [[transfer, event(1, "message", [])], []] });

    await commit(writer, db, [block]);

    const rows = await db.select({ height: BlockEvents.height, events: BlockEvents.events }).from(BlockEvents);
    expect(rows.map(row => ({ height: row.height, events: decodeEventLog(row.events) }))).toEqual([
      {
        height: 10,
        events: {
          block: [event(4, "slash", [["address", "akashvalcons1"]])],
          transactions: [{ index: 0, events: [transfer, event(1, "message", [])] }]
        }
      }
    ]);
  });

  it("skips a block that has no events at all", async () => {
    const { writer, db } = await setup();

    await commit(writer, db, [buildBlock(10, { txEvents: [[]] })]);

    expect(await db.select().from(BlockEvents)).toEqual([]);
  });

  it("finds the blocks holding an event type through the interned type ids", async () => {
    const { writer, db } = await setup();
    const blocks = [
      buildBlock(10, { txEvents: [[event(0, "transfer", [])]] }),
      buildBlock(11, { txEvents: [[event(0, "slash", [])], [event(0, "transfer", [])]] })
    ];

    await commit(writer, db, blocks);

    const [slash] = await db
      .select()
      .from(EventTypes)
      .where(sql`${EventTypes.type} = 'slash'`);
    const rows = await db
      .select({ height: BlockEvents.height })
      .from(BlockEvents)
      .where(sql`${BlockEvents.typeIds} @> ARRAY[${slash.id}]::integer[]`);
    expect(rows).toEqual([{ height: 11 }]);
  });

  it("leaves the rows unchanged when the same blocks are written again, as a replay does", async () => {
    const { writer, db } = await setup();
    const block = buildBlock(10, { txEvents: [[event(0, "transfer", [["amount", "1uakt"]])]] });
    await commit(writer, db, [block]);
    const before = await db.select().from(BlockEvents);

    await commit(container.resolve(EventsWriter), db, [block]);

    expect(await db.select().from(BlockEvents)).toEqual(before);
    expect(await db.select().from(EventTypes)).toHaveLength(1);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(BlockEvents);
    await db.delete(EventTypes);
    const writer = new EventsWriter(db, container.resolve(BulkInserter));
    return { writer, db };
  }

  async function commit(writer: EventsWriter, db: ChainDatabase, blocks: DecodedBlock[]) {
    const typeIds = await writer.internTypes(blocks);
    await db.transaction(tx => writer.write(tx, blocks, typeIds));
  }

  function buildBlock(height: number, input: { blockEvents?: ExplorerEvent[]; txEvents: ExplorerEvent[][] }): DecodedBlock {
    return {
      height,
      datetime: new Date("2026-12-08T00:00:00Z"),
      hash: Buffer.from("aa", "hex"),
      parentHash: null,
      proposerAddress: "PROPOSER",
      transactions: input.txEvents.map((explorerEvents, index) => buildTransaction(index, explorerEvents)),
      blockEvents: [],
      explorerBlockEvents: input.blockEvents ?? [],
      validatorPowers: [],
      lastCommit: null
    };
  }

  function buildTransaction(index: number, explorerEvents: ExplorerEvent[]): DecodedTransaction {
    return {
      index,
      hash: Buffer.from([index]),
      code: 0,
      gasUsed: 0,
      gasWanted: 0,
      fee: [],
      feePayer: null,
      feeGranter: null,
      memo: null,
      timeoutHeight: null,
      signers: [],
      codespace: null,
      errorLog: null,
      messages: [],
      events: [],
      explorerEvents,
      signerAddresses: []
    };
  }

  function event(index: number, type: string, attributes: [string, string][]): ExplorerEvent {
    return { index, type, msgIndex: null, attributes };
  }
});
