import { describe, expect, it } from "vitest";

import { envSchema } from "@src/config/env.config";
import { SyncLiveness } from "@src/pipeline/sync-liveness";

describe(SyncLiveness.name, () => {
  it("reports healthy before sync has recorded any progress", () => {
    const { liveness } = setup();

    expect(liveness.check(new Date("2026-12-20T12:00:00Z"))).toEqual({ healthy: true });
  });

  it("reports healthy up to the end of the window since the last progress", () => {
    const { liveness } = setup({ windowMs: 600_000 });
    liveness.recordProgress(new Date("2026-12-20T12:00:00Z"));

    expect(liveness.check(new Date("2026-12-20T12:10:00Z"))).toEqual({ healthy: true });
  });

  it("reports a stall once the window has passed with no progress", () => {
    const { liveness } = setup({ windowMs: 600_000 });
    liveness.recordProgress(new Date("2026-12-20T12:00:00Z"));

    expect(liveness.check(new Date("2026-12-20T12:10:00.001Z"))).toEqual({
      healthy: false,
      lastProgressAt: new Date("2026-12-20T12:00:00Z"),
      stalledForMs: 600_001
    });
  });

  it("measures the window from the latest progress", () => {
    const { liveness } = setup({ windowMs: 600_000 });
    liveness.recordProgress(new Date("2026-12-20T12:00:00Z"));
    liveness.recordProgress(new Date("2026-12-20T12:09:00Z"));

    expect(liveness.check(new Date("2026-12-20T12:15:00Z"))).toEqual({ healthy: true });
  });

  it("defaults to a ten minute window and the current time", () => {
    const { liveness } = setup();
    liveness.recordProgress(new Date(Date.now() - 600_000 - 1_000));

    expect(liveness.check()).toEqual(expect.objectContaining({ healthy: false }));
    liveness.recordProgress();
    expect(liveness.check()).toEqual({ healthy: true });
  });

  function setup(input: { windowMs?: number } = {}) {
    const config = envSchema.parse({
      POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit",
      ...(input.windowMs !== undefined ? { SYNC_LIVENESS_WINDOW_MS: String(input.windowMs) } : {})
    });
    return { liveness: new SyncLiveness(config) };
  }
});
