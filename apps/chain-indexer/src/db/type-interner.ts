import { inArray } from "drizzle-orm";

import type { EventTypes, MessageTypes } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";

type TypeTable = typeof MessageTypes | typeof EventTypes;

/**
 * Maps type strings to the ids of an interned type table, inserting the ones not seen before. It runs outside the commit
 * transaction on purpose: an id inserted inside a transaction that later rolls back would stay cached and break every retry.
 */
export class TypeInterner {
  readonly #db: ChainDatabase;
  readonly #table: TypeTable;
  readonly #ids = new Map<string, number>();

  constructor(db: ChainDatabase, table: TypeTable) {
    this.#db = db;
    this.#table = table;
  }

  async intern(types: Iterable<string>): Promise<ReadonlyMap<string, number>> {
    const uncached = [...new Set(types)].filter(type => !this.#ids.has(type));

    if (uncached.length > 0) {
      await this.#cacheIds(uncached);
    }

    return this.#ids;
  }

  /** Existing rows are selected before inserting: an insert that conflicts still consumes the id sequence, which would exhaust it across restarts. */
  async #cacheIds(uncached: string[]): Promise<void> {
    const table = this.#table as typeof MessageTypes;
    const existing = await this.#db.select().from(table).where(inArray(table.type, uncached));
    existing.forEach(row => this.#ids.set(row.type, row.id));

    const missing = uncached.filter(type => !this.#ids.has(type));

    if (missing.length === 0) {
      return;
    }

    const inserted = await this.#db
      .insert(table)
      .values(missing.map(type => ({ type })))
      .onConflictDoNothing()
      .returning();
    inserted.forEach(row => this.#ids.set(row.type, row.id));

    const insertedConcurrently = missing.filter(type => !this.#ids.has(type));

    if (insertedConcurrently.length > 0) {
      const rows = await this.#db.select().from(table).where(inArray(table.type, insertedConcurrently));
      rows.forEach(row => this.#ids.set(row.type, row.id));
    }
  }
}
