import type { AkashBlock } from "@akashnetwork/database/dbSchemas/akash";
import { addMinutes, addSeconds, getUnixTime, subSeconds } from "date-fns";
import { describe, expect, it } from "vitest";

import { SETTLED_BLOCK_MARGIN } from "@src/block/services/block-settlement/block-settlement.service";
import { app, initDb } from "@src/rest-app";

import { createAkashBlock, createValidator } from "@test/seeders";

describe("Blocks", () => {
  const blockFrequency = 15;
  const testData: {
    blocks?: AkashBlock[];
  } = {};
  let isDbInitialized = false;

  const setup = async () => {
    if (isDbInitialized) {
      return testData;
    }

    await initDb();
    const validator = await createValidator();

    const baseTime = new Date();
    testData.blocks = await Promise.all(
      Array.from({ length: 101 }, (_, i) => {
        return createAkashBlock({
          height: i + 1,
          proposer: validator.hexAddress,
          datetime: subSeconds(baseTime, (101 - i) * blockFrequency),
          isProcessed: true
        });
      })
    );
    isDbInitialized = true;

    return testData;
  };

  const expectBlocks = (blocksFound?: AkashBlock[], blocksExpected?: AkashBlock[]) => {
    expect(blocksFound?.length).toBe(blocksExpected?.length);

    const heightsFound = blocksFound?.map(block => block.height) || [];
    blocksExpected?.forEach(blockExpected => {
      expect(heightsFound).toContain(blockExpected.height);
    });
  };

  describe("GET /v1/blocks", () => {
    it("resolves 20 blocks by default", async () => {
      const { blocks } = await setup();

      const response = await app.request("/v1/blocks");
      const blocksFound = (await response.json()) as AkashBlock[];

      expect(response.status).toBe(200);
      expectBlocks(blocksFound, blocks?.slice(81, 101).reverse());
    });

    it("lets shared caches keep the latest blocks for a few block times", async () => {
      await setup();

      const response = await app.request("/v1/blocks");

      expect(response.headers.get("cache-control")).toBe("public, max-age=15, stale-while-revalidate=15");
    });

    it("resolves list of most recent blocks", async () => {
      const { blocks } = await setup();

      const response = await app.request("/v1/blocks?limit=2");
      const blocksFound = (await response.json()) as AkashBlock[];

      expect(response.status).toBe(200);
      expectBlocks(blocksFound, blocks?.slice(99, 101).reverse());
    });

    it("will not resolve more than 100 blocks", async () => {
      await setup();

      const response = await app.request("/v1/blocks?limit=101", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json" })
      });

      expect(response.status).toBe(400);
    });

    it("responds 400 for a fractional limit", async () => {
      const response = await app.request("/v1/blocks?limit=1.5");

      expect(response.status).toBe(400);
    });
  });

  describe("GET /v1/blocks/{height}", () => {
    it("resolves block by height", async () => {
      const { blocks } = await setup();

      const response = await app.request(`/v1/blocks/${blocks?.[0].height}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json" })
      });
      const blockFound = (await response.json()) as AkashBlock;

      expect(response.status).toBe(200);
      expectBlocks(blocks?.slice(0, 1), [blockFound]);
    });

    it("lets shared caches keep a block far enough behind the processed tip for an hour", async () => {
      await setup();

      const response = await app.request(`/v1/blocks/${101 - SETTLED_BLOCK_MARGIN}`);

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    });

    it("stores nothing for a block close to the processed tip", async () => {
      await setup();

      const response = await app.request(`/v1/blocks/${101 - SETTLED_BLOCK_MARGIN + 1}`);

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, no-store");
    });

    it("responds 400 for invalid height", async () => {
      await setup();

      const response = await app.request("/v1/blocks/a", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json" })
      });

      expect(response.status).toBe(400);
    });

    it.each(["1.5", "-1", "2147483648", "100000000000000000000"])("responds 400 for %s, which no block can have as its height", async height => {
      const response = await app.request(`/v1/blocks/${height}`);

      expect(response.status).toBe(400);
    });

    it("responds 404 for the highest height a block can have", async () => {
      await setup();

      const response = await app.request("/v1/blocks/2147483647");

      expect(response.status).toBe(404);
    });

    it("responds 404 for a block not found", async () => {
      await setup();

      const response = await app.request("/v1/blocks/0", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json" })
      });

      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("public, no-store");
    });
  });

  describe("GET /predicted-date-height/{timestamp}", () => {
    const baseTime = new Date();
    [
      {
        timestamp: getUnixTime(addSeconds(baseTime, 2)),
        expectedHeight: 102
      },
      {
        timestamp: getUnixTime(addSeconds(baseTime, 20)),
        expectedHeight: 103
      },
      {
        timestamp: getUnixTime(addMinutes(baseTime, 30)),
        expectedHeight: 221
      }
    ].forEach(({ timestamp, expectedHeight }) => {
      it(`resolves estimated height for a point in future ${timestamp}`, async () => {
        await setup();

        const response = await app.request(`/v1/predicted-date-height/${timestamp}`);

        expect(response.status).toBe(200);
        const data = (await response.json()) as { predictedHeight: number };
        expect(data.predictedHeight).toBeGreaterThanOrEqual(expectedHeight - 1);
        expect(data.predictedHeight).toBeLessThanOrEqual(expectedHeight + 1);
      });
    });

    it("responds 400 for a timestamp in the past", async () => {
      await setup();

      const response = await app.request("/v1/predicted-date-height/123");

      expect(response.status).toBe(400);
    });

    it("responds 400 for invalid timestamp", async () => {
      await setup();

      const response = await app.request("/v1/predicted-date-height/invalid-timestamp");

      expect(response.status).toBe(400);
    });

    it("responds 400 for an invalid block window", async () => {
      await setup();

      const response = await app.request("/v1/predicted-date-height/1717737600?blockWindow=invalid-block-window");

      expect(response.status).toBe(400);
    });

    it("responds 400 for a negative block window", async () => {
      await setup();

      const response = await app.request("/v1/predicted-date-height/1717737600?blockWindow=-1");

      expect(response.status).toBe(400);
    });
  });

  describe("GET /predicted-block-date/{height}", () => {
    const interval = (date: Date) => {
      return {
        from: getUnixTime(subSeconds(date, blockFrequency)),
        to: getUnixTime(addSeconds(date, blockFrequency))
      };
    };

    const baseTime = new Date();
    [
      {
        height: 102,
        expectedDate: interval(addSeconds(baseTime, 2))
      },
      {
        height: 103,
        expectedDate: interval(addSeconds(baseTime, 20))
      },
      {
        height: 221,
        expectedDate: interval(addMinutes(baseTime, 30))
      }
    ].forEach(({ height, expectedDate }) => {
      it(`resolves estimated date for a future height ${height}`, async () => {
        await setup();

        const response = await app.request(`/v1/predicted-block-date/${height}`);

        expect(response.status).toBe(200);
        const data = (await response.json()) as { predictedDate: string };
        const predictedUnixTime = getUnixTime(new Date(data.predictedDate));
        expect(predictedUnixTime).toBeGreaterThanOrEqual(expectedDate.from);
        expect(predictedUnixTime).toBeLessThanOrEqual(expectedDate.to);
      });
    });

    it("responds 400 for a height in the past", async () => {
      await setup();

      const response = await app.request("/v1/predicted-block-date/1");

      expect(response.status).toBe(400);
    });

    it("responds 400 for invalid height", async () => {
      await setup();

      const response = await app.request("/v1/predicted-block-date/invalid-height");

      expect(response.status).toBe(400);
    });

    it("responds 400 for a height too far in the future to predict a date", async () => {
      await setup();

      const response = await app.request("/v1/predicted-block-date/99999999999999999999999");

      expect(response.status).toBe(400);
    });

    it("responds 400 for an invalid block window", async () => {
      await setup();

      const response = await app.request("/v1/predicted-block-date/123?blockWindow=invalid-block-window");

      expect(response.status).toBe(400);
    });

    it("responds 400 for a negative block window", async () => {
      await setup();

      const response = await app.request("/v1/predicted-block-date/123?blockWindow=-1");

      expect(response.status).toBe(400);
    });
  });
});
