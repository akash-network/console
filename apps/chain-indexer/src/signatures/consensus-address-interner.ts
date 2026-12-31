import { inArray } from "drizzle-orm";

import { ConsensusAddresses } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";

/** Maps consensus addresses to their interned ids outside the commit transaction, for the reason given on `TypeInterner`. */
export class ConsensusAddressInterner {
  readonly #db: ChainDatabase;
  readonly #ids = new Map<string, number>();

  constructor(db: ChainDatabase) {
    this.#db = db;
  }

  async intern(addresses: Iterable<string>): Promise<ReadonlyMap<string, number>> {
    const uncached = [...new Set(addresses)].filter(address => !this.#ids.has(address));

    if (uncached.length > 0) {
      await this.#insertMissing(uncached);
      await this.#cacheExisting(uncached);
    }

    return this.#ids;
  }

  /** Existing rows are skipped before inserting, since a conflicting insert still consumes the id sequence. */
  async #insertMissing(uncached: string[]): Promise<void> {
    const existing = await this.#db.select().from(ConsensusAddresses).where(inArray(ConsensusAddresses.hexAddress, uncached));
    const known = new Set(existing.map(row => row.hexAddress));
    const missing = uncached.filter(address => !known.has(address));

    if (missing.length > 0) {
      await this.#db
        .insert(ConsensusAddresses)
        .values(missing.map(hexAddress => ({ hexAddress })))
        .onConflictDoNothing();
    }
  }

  async #cacheExisting(addresses: string[]): Promise<void> {
    const rows = await this.#db.select().from(ConsensusAddresses).where(inArray(ConsensusAddresses.hexAddress, addresses));
    rows.forEach(row => this.#ids.set(row.hexAddress, row.id));
  }
}
