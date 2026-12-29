import { eq, sql } from "drizzle-orm";
import sortBy from "lodash/sortBy";
import { inject, singleton } from "tsyringe";

import { DEFERRABLE_INDEXES } from "@src/db/deferrable-indexes";
import { liftWriterTimeouts } from "@src/db/lift-writer-timeouts";
import { IndexerDeferredIndexes } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";

/** Overlapping pods of one writer role both restore at boot; CREATE INDEX IF NOT EXISTS is not atomic across sessions, so the two are serialized. Distinct from the other advisory-lock keys of this app. */
export const INDEX_DEFERRAL_LOCK_KEY = 7_431_003;

/** Drops and restores loop over this list and only check names against the database, so no text read from it runs as SQL. */
const INDEXES_BY_NAME = sortBy(DEFERRABLE_INDEXES, "name");

type PresentIndex = {
  schema: string;
  name: string;
  definition: string;
};

/**
 * Drops the deferrable secondary indexes for a heavy backfill and recreates the ones recorded in
 * `indexer_deferred_indexes` afterwards, so a dropped index can never be forgotten: any run that
 * starts without the deferral flag restores whatever is recorded before doing anything else.
 */
@singleton()
export class DeferredIndexService {
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("DEFERRED_INDEXES");
  }

  async defer(): Promise<string[]> {
    const present = await this.#presentDeferrableIndexes();
    if (present.length === 0) {
      return [];
    }

    const names = present.map(index => index.name);
    await this.#db.transaction(async tx => {
      await liftWriterTimeouts(tx);
      await tx.execute(sql.raw(`SELECT pg_advisory_xact_lock(${INDEX_DEFERRAL_LOCK_KEY})`));
      await tx
        .insert(IndexerDeferredIndexes)
        .values(present.map(index => ({ name: index.name, definition: index.definition, deferredAt: new Date() })))
        .onConflictDoNothing();
      for (const index of INDEXES_BY_NAME) {
        if (!names.includes(index.name)) continue;
        await tx.execute(sql`DROP INDEX IF EXISTS ${sql.identifier(index.schema)}.${sql.identifier(index.name)}`);
      }
    });

    this.#logger.info({ event: "INDEXES_DEFERRED", indexes: names });
    return names;
  }

  async restore(): Promise<string[]> {
    return this.#db.transaction(async tx => {
      await liftWriterTimeouts(tx);
      await tx.execute(sql.raw(`SELECT pg_advisory_xact_lock(${INDEX_DEFERRAL_LOCK_KEY})`));
      const rows = await tx.select({ name: IndexerDeferredIndexes.name }).from(IndexerDeferredIndexes).orderBy(IndexerDeferredIndexes.name);
      const recorded = new Set(rows.map(row => row.name));
      const restored: string[] = [];

      for (const index of INDEXES_BY_NAME) {
        if (!recorded.delete(index.name)) continue;
        const startedAt = Date.now();
        this.#logger.info({ event: "INDEX_RESTORING", index: index.name });
        await tx.execute(sql.raw(index.createStatement));
        await tx.delete(IndexerDeferredIndexes).where(eq(IndexerDeferredIndexes.name, index.name));
        this.#logger.info({ event: "INDEX_RESTORED", index: index.name, durationMs: Date.now() - startedAt });
        restored.push(index.name);
      }
      if (recorded.size > 0) {
        this.#logger.error({ event: "DEFERRED_INDEXES_UNKNOWN", indexes: [...recorded] });
      }

      return restored;
    });
  }

  async listDeferred(): Promise<string[]> {
    const rows = await this.#db.select({ name: IndexerDeferredIndexes.name }).from(IndexerDeferredIndexes).orderBy(IndexerDeferredIndexes.name);
    return rows.map(row => row.name);
  }

  async #presentDeferrableIndexes(): Promise<PresentIndex[]> {
    const candidates = sql.join(
      DEFERRABLE_INDEXES.map(index => sql`(${index.schema}, ${index.name})`),
      sql`, `
    );
    const rows = await this.#db.execute<PresentIndex>(
      sql`SELECT schemaname AS schema, indexname AS name, indexdef AS definition FROM pg_indexes WHERE (schemaname, indexname) IN (${candidates}) ORDER BY indexname`
    );
    return [...rows];
  }
}

/** A restore or a deferral holds the deferral lock for its whole transaction, and its index builds hold their tables' locks just as long, so the held lock is what tells a writer its lock wait is on maintenance; pg_locks spans every database on the server, so only this database's lock counts. */
export async function isIndexMaintenanceRunning(db: ChainDatabase): Promise<boolean> {
  const [row] = await db.execute<{ running: boolean }>(
    sql`SELECT EXISTS (
      SELECT 1 FROM pg_locks
      WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND classid = 0 AND objid = ${INDEX_DEFERRAL_LOCK_KEY} AND objsubid = 1 AND granted AND pid <> pg_backend_pid()
    ) AS running`
  );
  return row.running;
}
