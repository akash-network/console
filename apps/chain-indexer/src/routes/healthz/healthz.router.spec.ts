import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { SyncLiveness } from "@src/pipeline/sync-liveness";
import { healthzRouter } from "@src/routes/healthz/healthz.router";

describe("GET /v1/healthz", () => {
  it("answers ok while sync is making progress or is not running", async () => {
    setup({ report: { healthy: true } });

    const response = await healthzRouter.request("/v1/healthz");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { status: "ok" } });
  });

  it("answers 503 with how long sync has been stalled", async () => {
    setup({ report: { healthy: false, lastProgressAt: new Date("2026-12-20T12:00:00Z"), stalledForMs: 660_999 } });

    const response = await healthzRouter.request("/v1/healthz");

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ data: { status: "stalled", lastProgressAt: "2026-12-20T12:00:00.000Z", stalledForSeconds: 660 } });
  });

  function setup(input: { report: ReturnType<SyncLiveness["check"]> }) {
    const liveness = mock<SyncLiveness>();
    liveness.check.mockReturnValue(input.report);
    container.registerInstance(SyncLiveness, liveness);
    return { liveness };
  }
});
