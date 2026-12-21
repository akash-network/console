import type { ServerType } from "@hono/node-server";
import { serve } from "@hono/node-server";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";

import { envSchema } from "@src/config/env.config";
import { PgClientService } from "@src/db/pg-client.service";
import { runWithRequestSignal } from "@src/db/request-query-cancellation";
import { cancelQueriesOnRequestAbort } from "@src/middlewares/cancel-queries-on-request-abort.middleware";

const SLEEP_SECONDS = 30;
const CANCELLED_WITHIN_MS = 5_000;

describe("request query cancellation", () => {
  const monitor = postgres(process.env.POSTGRES_DB_URI!, { max: 1 });
  const disposables: Array<() => Promise<unknown>> = [() => monitor.end()];

  afterAll(async () => {
    await Promise.all(disposables.map(dispose => dispose()));
  });

  it("cancels a running statement on the server when the request's signal aborts", async () => {
    const { db } = setup();
    const request = new AbortController();
    const startedAt = Date.now();

    const sleeping = runWithRequestSignal(request.signal, async () => await db.execute(sql`SELECT pg_sleep(${SLEEP_SECONDS})`));
    await waitForSleepingStatements(1);
    request.abort();

    await expect(sleeping).rejects.toMatchObject({ cause: expect.objectContaining({ code: "57014" }) });
    expect(Date.now() - startedAt).toBeLessThan(CANCELLED_WITHIN_MS);
    expect(await countSleepingStatements()).toBe(0);
  });

  it("cancels a statement running inside a transaction and rolls the transaction back", async () => {
    const { db } = setup();
    const request = new AbortController();

    const sleeping = runWithRequestSignal(request.signal, () => db.transaction(tx => tx.execute(sql`SELECT pg_sleep(${SLEEP_SECONDS})`)));
    await waitForSleepingStatements(1);
    request.abort();

    await expect(sleeping).rejects.toThrow();
    expect(await countSleepingStatements()).toBe(0);
    expect(await countIdleInTransaction()).toBe(0);
  });

  it("never sends a statement whose request was aborted before it got a connection", async () => {
    const { db } = setup();
    const request = new AbortController();
    request.abort();

    await expect(runWithRequestSignal(request.signal, async () => await db.execute(sql`SELECT pg_sleep(${SLEEP_SECONDS})`))).rejects.toThrow();
    expect(await countSleepingStatements()).toBe(0);
  });

  it("leaves a statement sent outside any request alone", async () => {
    const { db } = setup();

    const [row] = await db.execute<{ answer: number }>(sql`SELECT 42 AS answer`);

    expect(row.answer).toBe(42);
  });

  it("cancels the statement of an api request whose client hangs up", async () => {
    const { db } = setup();
    const app = new Hono();
    app.use("*", cancelQueriesOnRequestAbort);
    app.get("/sleep", async c => c.json(await db.execute(sql`SELECT pg_sleep(${SLEEP_SECONDS})`)));
    const origin = await listen(app);
    const client = new AbortController();
    const startedAt = Date.now();

    const response = fetch(`${origin}/sleep`, { signal: client.signal });
    await waitForSleepingStatements(1);
    client.abort();

    await expect(response).rejects.toThrow();
    await waitForSleepingStatements(0);
    expect(Date.now() - startedAt).toBeLessThan(CANCELLED_WITHIN_MS);
  });

  async function countSleepingStatements(): Promise<number> {
    const [row] = await monitor<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active' AND query LIKE '%pg_sleep%'
    `;
    return row.count;
  }

  async function countIdleInTransaction(): Promise<number> {
    const [row] = await monitor<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'
    `;
    return row.count;
  }

  async function waitForSleepingStatements(expected: number): Promise<void> {
    await expect.poll(countSleepingStatements, { timeout: CANCELLED_WITHIN_MS, interval: 20 }).toBe(expected);
  }

  async function listen(app: Hono): Promise<string> {
    const server = await new Promise<ServerType>(resolve => {
      const started = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(started));
    });
    disposables.push(() => new Promise(resolve => server.close(resolve)));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  function setup() {
    const pgClient = new PgClientService(envSchema.parse({ POSTGRES_DB_URI: process.env.POSTGRES_DB_URI, INDEXER_ROLE: "api" }));
    disposables.push(() => pgClient.dispose());
    return { db: drizzle(pgClient.client) };
  }
});
