import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { container } from "tsyringe";

import { type ApiPgDatabase, POSTGRES_DB, resolveTable } from "@src/core";
import { CORE_CONFIG } from "@src/core/providers/config.provider";
import { app } from "@src/rest-app";
import { RefusedSignupService } from "@src/workload-abuse/services/refused-signup/refused-signup.service";
import { WorkloadAbuseConfigService } from "@src/workload-abuse/services/workload-abuse-config/workload-abuse-config.service";

const PATH = "/internal/auth/refused-signups";

describe("POST /internal/auth/refused-signups", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("remembers the browser a sign-up was refused in, and answers with nothing", async () => {
    const { browser, report, countRefusals, wasRecentlyRefused } = await setup();

    const response = await report(browser);

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(await countRefusals()).toBe(1);
    expect(await wasRecentlyRefused(browser)).toBe(true);
    expect(await wasRecentlyRefused({ ...browser, ip: faker.internet.ipv4() })).toBe(false);
    expect(await wasRecentlyRefused({ ...browser, userAgent: "curl/8.7" })).toBe(false);
  });

  it("remembers a browser reported at an IPv4-mapped address as the IPv4 browser an account is created from", async () => {
    const { browser, report, wasRecentlyRefused } = await setup();

    await report({ ...browser, ip: `::ffff:${browser.ip}` });

    expect(await wasRecentlyRefused(browser)).toBe(true);
  });

  it("remembers a browser whose user agent is longer than an account stores, cut to that length", async () => {
    const { browser, report, wasRecentlyRefused } = await setup();
    const storedUserAgent = faker.string.alphanumeric(500);

    const response = await report({ ...browser, userAgent: `${storedUserAgent}${faker.string.alphanumeric(100_000)}` });

    expect(response.status).toBe(204);
    expect(await wasRecentlyRefused({ ...browser, userAgent: storedUserAgent })).toBe(true);
  });

  it("does not cache the answer downstream", async () => {
    const { browser, report } = await setup();

    const response = await report(browser);

    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    { caller: "no token", token: undefined },
    { caller: "the wrong token", token: faker.string.alphanumeric(32) }
  ])("rejects a caller with $caller and remembers nothing", async ({ token }) => {
    const { browser, report, countRefusals } = await setup();

    const response = await report(browser, { token });

    expect(response.status).toBe(401);
    expect(await countRefusals()).toBe(0);
  });

  it.each([
    { report: "an empty address", body: { ip: "", userAgent: "Mozilla/5.0 Chrome/142.0" } },
    { report: "an empty user agent", body: { ip: "203.0.113.7", userAgent: "" } },
    { report: "no address", body: { userAgent: "Mozilla/5.0 Chrome/142.0" } },
    { report: "no user agent", body: { ip: "203.0.113.7" } },
    { report: "a null address and user agent", body: { ip: null, userAgent: null } },
    { report: "nothing", body: {} },
    { report: "a word in place of the address", body: { ip: "unknown", userAgent: "Mozilla/5.0 Chrome/142.0" } },
    { report: "an oversized address", body: { ip: "1".repeat(100_000), userAgent: "Mozilla/5.0 Chrome/142.0" } }
  ])("answers a report of $report like any other, and remembers nothing", async ({ body }) => {
    const { report, countRefusals } = await setup();

    const response = await report(body);

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(await countRefusals()).toBe(0);
  });

  it("answers the same and remembers nothing while the hold is off", async () => {
    const { browser, report, countRefusals } = await setup({ mode: "off" });

    const response = await report(browser);

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(await countRefusals()).toBe(0);
  });

  it("rejects a body that is not a report through the shared error handler", async () => {
    const { report, countRefusals } = await setup();

    const response = await report({ ip: 2130706433, userAgent: ["Mozilla/5.0"] });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "BadRequestError", code: "validation_error" });
    expect(await countRefusals()).toBe(0);
  });

  it("stays out of the unauthenticated internal openapi document", async () => {
    const response = await app.request("/internal/doc");

    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).not.toContain("createRefusedSignup");
  });

  async function setup(input: { mode?: "off" | "report" | "enforce" } = {}) {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const refusedSignups = resolveTable("RefusedSignups");
    await db.delete(refusedSignups);

    const workloadAbuseConfig = container.resolve(WorkloadAbuseConfigService);
    const readWorkloadAbuseConfig = workloadAbuseConfig.get.bind(workloadAbuseConfig);
    const workloadAbuseOverrides: Partial<Record<Parameters<typeof readWorkloadAbuseConfig>[0], unknown>> = {
      WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_MODE: input.mode ?? "report",
      WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_WINDOW_MINUTES: 60
    };
    vi.spyOn(workloadAbuseConfig, "get").mockImplementation((key =>
      key in workloadAbuseOverrides ? workloadAbuseOverrides[key] : readWorkloadAbuseConfig(key)) as typeof workloadAbuseConfig.get);

    const internalToken = container.resolve(CORE_CONFIG).INTERNAL_API_TOKEN;
    const refusedSignupService = container.resolve(RefusedSignupService);

    return {
      browser: { ip: faker.internet.ipv4(), userAgent: `Mozilla/5.0 Chrome/${faker.number.int({ min: 100, max: 999 })}.0` },
      report: async (body: Record<string, unknown>, options: { token?: string } = { token: internalToken }) =>
        await app.request(PATH, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(options.token ? { "x-console-internal-token": options.token } : {})
          },
          body: JSON.stringify(body)
        }),
      countRefusals: async () => (await db.select({ id: refusedSignups.id }).from(refusedSignups)).length,
      wasRecentlyRefused: (browser: { ip: string; userAgent: string }) => refusedSignupService.wasRecentlyRefused(browser)
    };
  }
});
