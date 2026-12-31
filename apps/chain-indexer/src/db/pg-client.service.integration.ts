import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { envSchema } from "@src/config/env.config";
import { DeferredIndexService, INDEX_DEFERRAL_LOCK_KEY, isIndexMaintenanceRunning } from "@src/db/deferred-index.service";
import { liftWriterTimeouts } from "@src/db/lift-writer-timeouts";
import { PgClientService } from "@src/db/pg-client.service";
import * as schema from "@src/db/schema";
import { IndexerState } from "@src/db/schema";
import { advanceCheckpoint } from "@src/pipeline/checkpoint";
import { retryTransient } from "@src/pipeline/transient-retry";
import type { LoggerService } from "@src/providers/logging.provider";

describe(PgClientService.name, () => {
  const clients: Array<{ end(options?: { timeout?: number }): Promise<void> }> = [];

  afterEach(async () => {
    await Promise.all(clients.splice(0).map(client => client.end({ timeout: 5 })));
  });

  it("fails a writer's lock wait past the lock timeout and lets the retry commit once the lock is released", async () => {
    const { db, holdLock, logger } = setup({ WRITER_LOCK_TIMEOUT_MS: "200" });
    const lock = await holdLock("LOCK TABLE indexer_state IN ACCESS EXCLUSIVE MODE");
    logger.warn.mockImplementation(() => lock.release());

    await retryTransient(() => advanceCheckpoint(db, "sync", 42), { isStopped: () => false, logger, logContext: { event: "SYNC_BLOCK_RETRY", height: 42 } });

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "SYNC_BLOCK_RETRY", attempt: 1, error: expect.objectContaining({ cause: expect.objectContaining({ code: "55P03" }) }) })
    );
    expect(await db.select().from(IndexerState).where(eq(IndexerState.stream, "sync"))).toEqual([expect.objectContaining({ lastHeight: 42 })]);
  });

  it("keeps a writer waiting behind a deferred-index restore without spending its retries", async () => {
    const { db, holdLock, logger } = setup({ WRITER_LOCK_TIMEOUT_MS: "100" });
    const restore = await holdLock(`SELECT pg_advisory_xact_lock(${INDEX_DEFERRAL_LOCK_KEY})`, "LOCK TABLE indexer_state IN SHARE MODE");
    let lockWaits = 0;

    const committed = retryTransient(() => advanceCheckpoint(db, "sync", 43), {
      isStopped: () => false,
      logger,
      logContext: { event: "SYNC_BLOCK_RETRY", height: 43 },
      indexRestore: { isRunning: () => isIndexMaintenanceRunning(db), onWait: () => lockWaits++ }
    });
    await expect.poll(() => lockWaits, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    await restore.release();
    await committed;

    expect(logger.warn.mock.calls).toEqual([[{ event: "WRITER_WAITING_FOR_INDEX_RESTORE", retryEvent: "SYNC_BLOCK_RETRY", height: 43 }]]);
    expect(logger.error).not.toHaveBeenCalled();
    expect(await db.select().from(IndexerState).where(eq(IndexerState.stream, "sync"))).toEqual([expect.objectContaining({ lastHeight: 43 })]);
  });

  it("sees index maintenance only while another session holds the deferral lock", async () => {
    const { db, holdLock } = setup({});
    const before = await isIndexMaintenanceRunning(db);
    const maintenance = await holdLock(`SELECT pg_advisory_xact_lock(${INDEX_DEFERRAL_LOCK_KEY})`);

    const during = await isIndexMaintenanceRunning(db);
    await maintenance.release();

    expect([before, during, await isIndexMaintenanceRunning(db)]).toEqual([false, true, false]);
  });

  it("ignores the deferral lock a session of another database on the same server holds", async () => {
    const { db, holdLockIn, otherDatabaseUri } = setup({});
    const otherDatabaseMaintenance = await holdLockIn(otherDatabaseUri, `SELECT pg_advisory_xact_lock(${INDEX_DEFERRAL_LOCK_KEY})`);

    const running = await isIndexMaintenanceRunning(db);
    await otherDatabaseMaintenance.release();

    expect(running).toBe(false);
  });

  it("cancels a writer statement that runs past the statement timeout", async () => {
    const { db } = setup({ WRITER_STATEMENT_TIMEOUT_MS: "100" });

    await expect(db.execute(sql`SELECT pg_sleep(1)`)).rejects.toMatchObject({ cause: expect.objectContaining({ code: "57014" }) });
  });

  it("ends a writer session left idle inside a transaction", async () => {
    const { client } = setup({ WRITER_IDLE_IN_TRANSACTION_TIMEOUT_MS: "100" });

    const idle = client.begin(async tx => {
      await tx`SELECT 1`;
      await delay(500);
      await tx`SELECT 1`;
    });

    await expect(idle).rejects.toThrow();
  });

  it("lets maintenance run past the writer timeouts inside its own transaction only", async () => {
    const { db } = setup({ WRITER_STATEMENT_TIMEOUT_MS: "100", WRITER_LOCK_TIMEOUT_MS: "100" });

    const settings = await db.transaction(async tx => {
      await liftWriterTimeouts(tx);
      await tx.execute(sql`SELECT pg_sleep(0.3)`);
      return [
        ...(await tx.execute<{ statement_timeout: string; lock_timeout: string }>(
          sql`SELECT current_setting('statement_timeout') AS statement_timeout, current_setting('lock_timeout') AS lock_timeout`
        ))
      ];
    });

    expect(settings).toEqual([{ statement_timeout: "0", lock_timeout: "0" }]);
    await expect(db.execute(sql`SELECT pg_sleep(0.3)`)).rejects.toMatchObject({ cause: expect.objectContaining({ code: "57014" }) });
  });

  it("restores deferred indexes behind another pod's restore however long it holds the lock", async () => {
    const { db, holdLock } = setup({ WRITER_LOCK_TIMEOUT_MS: "100" });
    const deferredIndexes = new DeferredIndexService(db, mock<LoggerService>());
    const lock = await holdLock(`SELECT pg_advisory_xact_lock(${INDEX_DEFERRAL_LOCK_KEY})`);

    const restored = deferredIndexes.restore();
    await delay(400);
    await lock.release();

    await expect(restored).resolves.toEqual([]);
  });

  it.each([
    { role: "backfill", expected: "off" },
    { role: "sync", expected: "on" }
  ])("runs the $role role's sessions with synchronous_commit $expected", async ({ role, expected }) => {
    const { client } = setup({ INDEXER_ROLE: role, BACKFILL_FROM_HEIGHT: "1", BACKFILL_TO_HEIGHT: "2" });

    const [setting] = await client`SHOW synchronous_commit`;

    expect(setting.synchronous_commit).toBe(expected);
  });

  function setup(overrides: Record<string, string>) {
    const config = envSchema.parse({ POSTGRES_DB_URI: process.env.POSTGRES_DB_URI, INDEXER_ROLE: "sync", ...overrides });
    const { client } = new PgClientService(config);
    clients.push(client);
    const db = drizzle(client, { schema });
    const logger = mock<LoggerService>();

    const otherDatabaseUri = Object.assign(new URL(config.POSTGRES_DB_URI), { pathname: "/postgres" }).toString();

    const holdLockIn = async (databaseUri: string, ...statements: string[]) => {
      const holder = postgres(databaseUri, { max: 1 });
      clients.push(holder);
      let release: () => void = () => undefined;
      const released = new Promise<void>(resolve => (release = resolve));
      let acquired: () => void = () => undefined;
      const isHeld = new Promise<void>(resolve => (acquired = resolve));
      const transaction = holder.begin(async tx => {
        for (const statement of statements) {
          await tx.unsafe(statement);
        }
        acquired();
        await released;
      });
      await isHeld;
      return {
        release: async () => {
          release();
          await transaction;
        }
      };
    };
    const holdLock = (...statements: string[]) => holdLockIn(config.POSTGRES_DB_URI, ...statements);

    return { db, client, holdLock, holdLockIn, otherDatabaseUri, logger };
  }
});
