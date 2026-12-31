import { inArray } from "drizzle-orm";
import chunk from "lodash/chunk";
import { LRUCache } from "lru-cache";
import { inject, singleton } from "tsyringe";

import { INSERT_CHUNK_SIZE } from "@src/db/insert-chunk-size";
import { Accounts } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

/**
 * Resolves mid-chain addresses to account ids, creating any that don't exist yet. Unlike the genesis
 * account-seeder (which owns an empty table and reads ids straight back from `returning()`), addresses
 * appear unboundedly during sync, so recently seen ids are kept in a bounded LRU and the rest resolve per batch:
 * select existing, insert the rest with `onConflictDoNothing().returning()`, then re-select any lost to a concurrent writer.
 * It runs on the base connection, not the commit transaction, so the interned rows are visible when the
 * transaction inserts ledger rows that reference them, and a rolled-back block never takes back an id it cached.
 */
/** A miss means the caller's address-collection pass and its row-building pass disagree — an indexer bug, not chain data. */
export function requireAccountId(accountIds: Map<string, number>, address: string): number {
  const id = accountIds.get(address);
  if (id === undefined) {
    throw new Error(`No interned account id for address ${address}`);
  }
  return id;
}

const MAX_CACHED_ADDRESS_BYTES = 64 * 1024 * 1024;

/** Approximate heap cost of one cached entry beyond its address characters. */
const CACHED_ENTRY_OVERHEAD_BYTES = 64;

@singleton()
export class AccountInterner {
  readonly #db: ChainDatabase;
  readonly #cachedIds = new LRUCache<string, number>({
    maxSize: MAX_CACHED_ADDRESS_BYTES,
    sizeCalculation: (_id, address) => address.length * 2 + CACHED_ENTRY_OVERHEAD_BYTES
  });

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async resolve(addresses: Iterable<string>): Promise<Map<string, number>> {
    const idByAddress = new Map<string, number>();
    const uncached: string[] = [];
    for (const address of new Set(addresses)) {
      const id = this.#cachedIds.get(address);
      if (id === undefined) {
        uncached.push(address);
      } else {
        idByAddress.set(address, id);
      }
    }

    for (const [address, id] of await this.#resolveUncached(uncached)) {
      this.#cachedIds.set(address, id);
      idByAddress.set(address, id);
    }

    return idByAddress;
  }

  async #resolveUncached(unique: string[]): Promise<Map<string, number>> {
    const idByAddress = new Map<string, number>();

    await this.#selectInto(idByAddress, unique);

    const missing = unique.filter(address => !idByAddress.has(address));
    if (missing.length === 0) {
      return idByAddress;
    }

    for (const addressChunk of chunk(missing, INSERT_CHUNK_SIZE)) {
      const inserted = await this.#db
        .insert(Accounts)
        .values(addressChunk.map(address => ({ address })))
        .onConflictDoNothing()
        .returning({ id: Accounts.id, address: Accounts.address });
      inserted.forEach(row => idByAddress.set(row.address, row.id));
    }

    const stillMissing = missing.filter(address => !idByAddress.has(address));
    if (stillMissing.length > 0) {
      await this.#selectInto(idByAddress, stillMissing);
    }

    return idByAddress;
  }

  async #selectInto(idByAddress: Map<string, number>, addresses: string[]): Promise<void> {
    for (const addressChunk of chunk(addresses, INSERT_CHUNK_SIZE)) {
      const rows = await this.#db.select({ id: Accounts.id, address: Accounts.address }).from(Accounts).where(inArray(Accounts.address, addressChunk));
      rows.forEach(row => idByAddress.set(row.address, row.id));
    }
  }
}
