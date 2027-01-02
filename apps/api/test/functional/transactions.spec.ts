import type { Transaction } from "@akashnetwork/database/dbSchemas/base";
import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";

import { SETTLED_BLOCK_MARGIN } from "@src/block/services/block-settlement/block-settlement.service";
import { app, initDb } from "@src/rest-app";

import { createAkashBlock, createTransaction, createValidator } from "@test/seeders";

describe("Transactions", () => {
  const PROCESSED_TIP = 100;
  const testData: { settled?: Transaction; recent?: Transaction } = {};
  let isDbInitialized = false;

  describe("GET /v1/transactions", () => {
    it("lets shared caches keep the latest transactions for a few block times", async () => {
      await setup();

      const response = await app.request("/v1/transactions");

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=15, stale-while-revalidate=15");
    });

    it("responds 400 for a fractional limit", async () => {
      const response = await app.request("/v1/transactions?limit=1.5");

      expect(response.status).toBe(400);
    });
  });

  describe("GET /v1/transactions/{hash}", () => {
    it("lets shared caches keep a transaction far enough behind the processed tip for an hour", async () => {
      const { settled } = await setup();

      const response = await app.request(`/v1/transactions/${settled.hash}`);

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    });

    it("stores nothing for a transaction close to the processed tip", async () => {
      const { recent } = await setup();

      const response = await app.request(`/v1/transactions/${recent.hash}`);

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, no-store");
    });

    it("stores nothing for a transaction that is not indexed yet", async () => {
      await setup();

      const response = await app.request(`/v1/transactions/${faker.string.hexadecimal({ length: 64, prefix: "" })}`);

      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("public, no-store");
    });
  });

  async function setup() {
    if (!isDbInitialized) {
      await initDb();
      const validator = await createValidator();
      await Promise.all(
        Array.from({ length: PROCESSED_TIP }, (_, index) =>
          createAkashBlock({ height: index + 1, proposer: validator.hexAddress, isProcessed: true, datetime: faker.date.recent() })
        )
      );
      testData.settled = await createTransaction({ height: PROCESSED_TIP - SETTLED_BLOCK_MARGIN, index: 0 });
      testData.recent = await createTransaction({ height: PROCESSED_TIP - SETTLED_BLOCK_MARGIN + 1, index: 0 });
      isDbInitialized = true;
    }

    return { settled: testData.settled!, recent: testData.recent! };
  }
});
