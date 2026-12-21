import type { Provider } from "@akashnetwork/database/dbSchemas/akash";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { subDays } from "date-fns";
import nock from "nock";
import { container } from "tsyringe";

import { cacheEngine } from "@src/caching/helpers";
import type { ProviderEarningsResponse } from "@src/provider/http-schemas/provider-earnings.schema";
import { app, initDb } from "@src/rest-app";

import { createAkashBlock, createProvider } from "@test/seeders";
import { formatUTCDate } from "@test/utils";

describe("Provider Earnings API", () => {
  let provider: Provider;

  beforeAll(async () => {
    await initDb();

    provider = await createProvider();
    await Promise.all([
      createAkashBlock({
        datetime: new Date().toISOString(),
        isProcessed: true,
        totalUUsdSpent: 1000,
        height: 300
      }),
      createAkashBlock({
        datetime: subDays(Date.now(), 1).toISOString(),
        height: 200
      }),
      createAkashBlock({
        datetime: subDays(Date.now(), 2).toISOString(),
        height: 100
      })
    ]);
  });

  afterAll(async () => {
    await container.dispose();
    cacheEngine.clearAllKeyInCache();
  });

  afterEach(() => {
    nock.cleanAll();
  });

  describe("GET /v1/provider-earnings/{owner}?from=YYYY-MM-DD&to=YYYY-MM-DD", () => {
    it("should return earnings for a valid provider and date range", async () => {
      const from = formatUTCDate(subDays(Date.now(), 2));
      const to = formatUTCDate(subDays(Date.now(), 1));

      const response = await app.request(`/v1/provider-earnings/${provider.owner}?from=${from}&to=${to}`);

      const data = (await response.json()) as ProviderEarningsResponse;

      expect(response.status).toBe(200);
      expect(data).toHaveProperty("earnings");
      expect(data.earnings).toHaveProperty("totalUAktEarned");
      expect(data.earnings).toHaveProperty("totalUUsdcEarned");
      expect(data.earnings).toHaveProperty("totalUActEarned");
      expect(data.earnings).toHaveProperty("totalUUsdEarned");
    });

    it("should return 404 for an invalid provider", async () => {
      const nonExistentOwner = "0x1234567890abcdef1234567890abcdef12345678";
      const from = formatUTCDate(subDays(Date.now(), 2));
      const to = formatUTCDate(subDays(Date.now(), 1));

      const res = await app.request(`/v1/provider-earnings/${nonExistentOwner}?from=${from}&to=${to}`);
      expect(res.status).toBe(404);

      const data = (await res.json()) as any;
      expect(data.message).toBe("Provider not found");
    });

    it("should return 400 for invalid date format", async () => {
      const res = await app.request(`/v1/provider-earnings/${provider.owner}?from=bad-date&to=bad-date`);
      expect(res.status).toBe(400);
    });

    it("should return 400 if required params are missing", async () => {
      const res = await app.request(`/v1/provider-earnings/${provider.owner}`);
      expect(res.status).toBe(400);
    });
  });
});
