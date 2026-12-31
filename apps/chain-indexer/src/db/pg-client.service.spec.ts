import { describe, expect, it } from "vitest";

import { envSchema } from "@src/config/env.config";
import { PgClientService } from "@src/db/pg-client.service";
import { runWithRequestSignal } from "@src/db/request-query-cancellation";

describe(PgClientService.name, () => {
  it("opens read-only connections with a statement timeout for the api role", () => {
    const { client } = setup({ role: "api" });

    expect(client.options.connection).toEqual(expect.objectContaining({ default_transaction_read_only: true, statement_timeout: 9_000 }));
  });

  it("honours a configured statement timeout for the api role", () => {
    const { client } = setup({ role: "api", statementTimeoutMs: 5_000 });

    expect(client.options.connection).toEqual(expect.objectContaining({ statement_timeout: 5_000 }));
  });

  it.each(["sync", "backfill", "jobs"] as const)("bounds the %s role's read-write sessions with the default writer timeouts", role => {
    const { client } = setup({ role });

    expect(client.options.connection.default_transaction_read_only).toBeUndefined();
    expect(client.options.connection).toEqual(
      expect.objectContaining({ statement_timeout: 600_000, lock_timeout: 120_000, idle_in_transaction_session_timeout: 300_000 })
    );
  });

  it("turns off synchronous commit for the backfill role, which also runs module replays", () => {
    const { client } = setup({ role: "backfill" });

    expect(client.options.connection.synchronous_commit).toBe("off");
  });

  it.each(["api", "sync", "jobs"] as const)("keeps synchronous commit at the server default for the %s role", role => {
    const { client } = setup({ role });

    expect(client.options.connection.synchronous_commit).toBeUndefined();
  });

  it.each(["api", "sync"] as const)("drops a %s query whose request was aborted before it reached the server", async role => {
    const { client } = setup({ role });
    const request = new AbortController();
    request.abort();

    const query = runWithRequestSignal(request.signal, async () => await client.unsafe("SELECT 1"));

    await expect(query).rejects.toMatchObject({ code: "57014" });
  });

  it("honours configured writer timeouts, including 0 to disable one", () => {
    const { client } = setup({
      role: "sync",
      writer: { WRITER_STATEMENT_TIMEOUT_MS: "0", WRITER_LOCK_TIMEOUT_MS: "5000", WRITER_IDLE_IN_TRANSACTION_TIMEOUT_MS: "7000" }
    });

    expect(client.options.connection).toEqual(
      expect.objectContaining({ statement_timeout: 0, lock_timeout: 5_000, idle_in_transaction_session_timeout: 7_000 })
    );
  });

  it("rejects a negative writer timeout", () => {
    expect(() => setup({ role: "sync", writer: { WRITER_LOCK_TIMEOUT_MS: "-1" } })).toThrow();
  });

  function setup(input: { role: "api" | "sync" | "backfill" | "jobs"; statementTimeoutMs?: number; writer?: Record<string, string> }) {
    const config = envSchema.parse({
      POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit",
      INDEXER_ROLE: input.role,
      BACKFILL_FROM_HEIGHT: "1",
      BACKFILL_TO_HEIGHT: "2",
      ...(input.statementTimeoutMs ? { API_STATEMENT_TIMEOUT_MS: String(input.statementTimeoutMs) } : {}),
      ...input.writer
    });
    const service = new PgClientService(config);
    return { client: service.client };
  }
});
