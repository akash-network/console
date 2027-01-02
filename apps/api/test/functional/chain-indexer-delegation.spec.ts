import nock from "nock";
import { container } from "tsyringe";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { GetAddressTransactionsResponseSchema } from "@src/address/http-schemas/address.schema";
import { envSchema } from "@src/chain-indexer/config/env.config";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { DashboardDataResponse } from "@src/dashboard/http-schemas/dashboard-data/dashboard-data.schema";
import { DashboardDataResponseSchema } from "@src/dashboard/http-schemas/dashboard-data/dashboard-data.schema";
import { app, initDb } from "@src/rest-app";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createAkashBlock } from "@test/seeders/akash-block.seeder";

const CHAIN_INDEXER_URL = "http://chain-indexer.test";

container.register(CHAIN_INDEXER_CONFIG, { useValue: envSchema.parse({ CHAIN_INDEXER_API_BASE_URL: CHAIN_INDEXER_URL }) });

describe("Chain indexer delegation", () => {
  beforeAll(async () => {
    await initDb();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  describe("GET /v1/addresses/{address}/transactions/{skip}/{limit}", () => {
    it("serves the legacy shape from chain-indexer while the flag is on", async () => {
      const { address } = setup({ flagOn: true });
      nock(CHAIN_INDEXER_URL)
        .get(`/v1/addresses/${address}/transactions`)
        .query({ skip: "0", limit: "2" })
        .reply(200, {
          data: {
            hasMore: true,
            nextCursor: "5457200-0",
            transactions: [
              {
                height: 5457200,
                datetime: "2026-09-25T23:38:00.000Z",
                hash: "AB12",
                code: 0,
                error: null,
                gasUsed: 50,
                gasWanted: 70,
                fee: [{ denom: "uakt", amount: "1250" }],
                memo: "rent",
                roles: ["signer"],
                messages: [{ index: 0, type: "/cosmos.bank.v1beta1.MsgSend", amount: null }]
              }
            ]
          }
        });

      const response = await app.request(`/v1/addresses/${address}/transactions/0/2`);

      expect(response.status).toBe(200);
      const body = await response.json();
      expect(GetAddressTransactionsResponseSchema.parse(body)).toEqual(body);
      expect(body).toEqual({
        hasMore: true,
        results: [
          {
            height: 5457200,
            datetime: "2026-09-25T23:38:00.000Z",
            hash: "AB12",
            isSuccess: true,
            error: null,
            gasUsed: 50,
            gasWanted: 70,
            fee: 1250,
            memo: "rent",
            isSigner: true,
            messages: [{ id: "AB12-0", type: "/cosmos.bank.v1beta1.MsgSend", amount: 0, isReceiver: false }]
          }
        ]
      });
    });

    it("serves from the legacy indexer, without calling chain-indexer, while the flag is off", async () => {
      const { address } = setup({ flagOn: false });
      const chainIndexer = nock(CHAIN_INDEXER_URL).get(/.*/).reply(500);

      const response = await app.request(`/v1/addresses/${address}/transactions/0/2`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ results: [], hasMore: false });
      expect(chainIndexer.isDone()).toBe(false);
    });

    it("answers 400 for a skip beyond 10,000 while the flag is on, without calling chain-indexer or the legacy indexer", async () => {
      const { address } = setup({ flagOn: true });
      const chainIndexer = nock(CHAIN_INDEXER_URL)
        .get(/.*/)
        .reply(200, { data: { hasMore: false, nextCursor: null, transactions: [] } });

      const response = await app.request(`/v1/addresses/${address}/transactions/10001/10`);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ message: "skip must be at most 10000" });
      expect(chainIndexer.isDone()).toBe(false);
    });

    it("serves a skip of 10,000 from the legacy indexer while the flag is off", async () => {
      const { address } = setup({ flagOn: false });

      const response = await app.request(`/v1/addresses/${address}/transactions/10000/10`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ results: [], hasMore: false });
    });

    it("answers 400 for a skip beyond 10,000 while the flag is off", async () => {
      const { address } = setup({ flagOn: false });

      const response = await app.request(`/v1/addresses/${address}/transactions/10001/10`);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ message: "skip must be at most 10000" });
    });
  });

  describe("GET /v1/dashboard-data", () => {
    const LEGACY_HEIGHT = 4_242;

    beforeAll(async () => {
      await createAkashBlock({ height: LEGACY_HEIGHT, datetime: new Date(), isProcessed: true, totalUUsdSpent: 10 });
    });

    it("serves the now and compare blocks from chain-indexer while the flag is on", async () => {
      setup({ flagOn: true });
      nock(CHAIN_INDEXER_URL)
        .get("/v1/network-stats")
        .query({ days: "3" })
        .reply(200, {
          data: {
            height: 5457211,
            datetime: "2026-09-25T23:39:08.746Z",
            activeLeaseCount: 12,
            totalLeaseCount: 1000,
            transactionCount: 0,
            activeProviderCount: 5,
            active: { cpuUnits: 4000, gpuUnits: 2, memoryBytes: 8192, ephemeralStorageBytes: 4000, persistentStorageBytes: 96 },
            totalSpent: { uakt: "5000.000000000000000000", uusdc: "200", uact: "100" },
            totalUsdSpent: "12.500000000000000000",
            daily: []
          }
        });

      const response = await app.request("/v1/dashboard-data");

      expect(response.status).toBe(200);
      const body = (await response.json()) as DashboardDataResponse;
      expect(DashboardDataResponseSchema.parse(body)).toEqual(body);
      expect(body.now).toMatchObject({
        height: 5457211,
        activeLeaseCount: 12,
        totalLeaseCount: 1000,
        totalUAktSpent: 5000,
        totalUActSpent: 300,
        totalUUsdSpent: 12_500_000,
        activeStorage: 4096
      });
      expect(body.compare.height).toBe(5457211);
    });

    it("serves the now and compare blocks from the legacy indexer while the flag is off", async () => {
      setup({ flagOn: false });
      const chainIndexer = nock(CHAIN_INDEXER_URL).get(/.*/).reply(500);

      const response = await app.request("/v1/dashboard-data");

      expect(response.status).toBe(200);
      const body = (await response.json()) as DashboardDataResponse;
      expect(body.now.height).toBe(LEGACY_HEIGHT);
      expect(chainIndexer.isDone()).toBe(false);
    });

    it("falls back to the legacy indexer when chain-indexer fails while the flag is on", async () => {
      setup({ flagOn: true });
      const chainIndexer = nock(CHAIN_INDEXER_URL).get("/v1/network-stats").query(true).reply(503);

      const response = await app.request("/v1/dashboard-data");

      expect(response.status).toBe(200);
      const body = (await response.json()) as DashboardDataResponse;
      expect(body.now.height).toBe(LEGACY_HEIGHT);
      expect(body.compare.height).toBe(LEGACY_HEIGHT);
      expect(chainIndexer.isDone()).toBe(true);
    });
  });

  function setup(input: { flagOn: boolean }) {
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockReturnValue(input.flagOn);
    const address = createAkashAddress();
    return { address };
  }
});
