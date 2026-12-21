import { describe, expect, it, onTestFinished, vi } from "bun:test";

import { cacheRegistry, NOMINAL_ENTRY_BYTES } from "./cache-registry";
import { cacheEngine, cacheResponse, Memoize, memoizeAsync } from "./helpers";
import MemoryCacheEngine from "./memoryCacheEngine";

describe("Memoize Function", () => {
  describe("cacheResponse function", () => {
    it("should return cached data immediately when available and valid", async () => {
      setup();

      const mockData = { test: "data" };
      const cachedObject = { date: new Date(), data: mockData };

      cacheEngine.storeInCache("test-key", cachedObject);

      const refreshRequest = vi.fn().mockResolvedValue({ new: "data" });

      const result = await cacheResponse(120, "test-key", refreshRequest);

      expect(result).toEqual(mockData);
      expect(refreshRequest).not.toHaveBeenCalled();
    });

    it("should return expired cached data immediately and start background refresh", async () => {
      setup();

      const mockData = { test: "data" };
      const expiredDate = new Date(Date.now() - 200 * 1000); // 200 seconds ago
      const cachedObject = { date: expiredDate, data: mockData };

      cacheEngine.storeInCache("test-key", cachedObject);

      const refreshRequest = vi.fn().mockResolvedValue({ new: "data" });

      const result = await cacheResponse(120, "test-key", refreshRequest);

      expect(result).toEqual(mockData);
      expect(refreshRequest).toHaveBeenCalledTimes(1);

      // Wait for background refresh to complete
      await new Promise(resolve => setTimeout(resolve, 10));

      // Verify new data was cached
      const updatedCache = cacheEngine.getFromCache("test-key");
      expect(updatedCache).toEqual({ date: expect.any(Date), data: { new: "data" } });
    });

    it("should not start multiple background refreshes for the same key", async () => {
      setup();

      const mockData = { test: "data" };
      const expiredDate = new Date(Date.now() - 200 * 1000);
      const cachedObject = { date: expiredDate, data: mockData };

      cacheEngine.storeInCache("test-key", cachedObject);

      const refreshRequest = vi.fn().mockResolvedValue({ new: "data" });

      // Make multiple concurrent calls
      const promises = [
        cacheResponse(120, "test-key", refreshRequest),
        cacheResponse(120, "test-key", refreshRequest),
        cacheResponse(120, "test-key", refreshRequest)
      ];

      const results = await Promise.all(promises);

      expect(results).toEqual([mockData, mockData, mockData]);
      expect(refreshRequest).toHaveBeenCalledTimes(1); // Only one background refresh
    });

    it("should make new request and wait for it when no cached data exists", async () => {
      setup();

      const newData = { fresh: "data" };
      const refreshRequest = vi.fn().mockResolvedValue(newData);

      const result = await cacheResponse(120, "test-key", refreshRequest);

      expect(result).toEqual(newData);
      expect(refreshRequest).toHaveBeenCalledTimes(1);

      // Verify data was cached
      const cachedData = cacheEngine.getFromCache("test-key");
      expect(cachedData).toEqual({ date: expect.any(Date), data: newData });
    });

    it("should handle errors in background refresh gracefully", async () => {
      setup();

      const mockData = { test: "data" };
      const expiredDate = new Date(Date.now() - 200 * 1000);
      const cachedObject = { date: expiredDate, data: mockData };

      cacheEngine.storeInCache("test-key", cachedObject);

      const refreshRequest = vi.fn().mockRejectedValue(new Error("Background refresh failed"));

      const result = await cacheResponse(120, "test-key", refreshRequest);

      expect(result).toEqual(mockData); // Should still return cached data
      expect(refreshRequest).toHaveBeenCalledTimes(1);

      // Wait for background refresh to complete
      await new Promise(resolve => setTimeout(resolve, 10));

      // Verify the original cached data is still there (not overwritten with undefined)
      const cachedData = cacheEngine.getFromCache("test-key");
      expect(cachedData).toEqual(cachedObject);
    });

    it("should propagate errors when no cached data exists", async () => {
      setup();

      const error = new Error("Request failed");
      const refreshRequest = vi.fn().mockRejectedValue(error);

      await expect(cacheResponse(120, "test-key", refreshRequest)).rejects.toThrow("Request failed");
    });

    it("should not store undefined values in cache", async () => {
      setup();

      const mockData = { test: "data" };
      const expiredDate = new Date(Date.now() - 200 * 1000);
      const cachedObject = { date: expiredDate, data: mockData };

      cacheEngine.storeInCache("test-key", cachedObject);

      const refreshRequest = vi.fn().mockResolvedValue(undefined);

      const result = await cacheResponse(120, "test-key", refreshRequest);

      expect(result).toEqual(mockData); // Should still return cached data
      expect(refreshRequest).toHaveBeenCalledTimes(1);

      // Wait for background refresh to complete
      await new Promise(resolve => setTimeout(resolve, 10));

      // Verify the original cached data is still there (not overwritten with undefined)
      const cachedData = cacheEngine.getFromCache("test-key");
      expect(cachedData).toEqual(cachedObject);
    });

    it("should prevent race conditions in cold-start path", async () => {
      setup();

      const newData = { fresh: "data" };
      let resolveRequest: (value: any) => void;
      let requestCount = 0;

      const refreshRequest = vi.fn().mockImplementation(() => {
        requestCount++;
        return new Promise(resolve => {
          resolveRequest = resolve;
        });
      });

      // Start multiple concurrent calls
      const promises = [
        cacheResponse(120, "test-key", refreshRequest),
        cacheResponse(120, "test-key", refreshRequest),
        cacheResponse(120, "test-key", refreshRequest)
      ];

      // Wait a bit to ensure all calls have started
      await new Promise(resolve => setTimeout(resolve, 10));

      // Resolve the request
      resolveRequest!(newData);

      const results = await Promise.all(promises);

      // All calls should return the same result
      expect(results).toEqual([newData, newData, newData]);

      // Only one request should have been made
      expect(requestCount).toBe(1);
      expect(refreshRequest).toHaveBeenCalledTimes(1);
    });

    describe("when the cached entry is expired but within its stale window", () => {
      it.each([
        { ttlInSeconds: 6, ageInSeconds: 6 },
        { ttlInSeconds: 6, ageInSeconds: 11 },
        { ttlInSeconds: 120, ageInSeconds: 239 },
        { ttlInSeconds: 3600, ageInSeconds: 3600 + 299 }
      ])("serves a $ageInSeconds s old entry with a $ttlInSeconds s ttl and refreshes it in the background", async ({ ttlInSeconds, ageInSeconds }) => {
        const { cachedData } = setup({ cachedAgeInSeconds: ageInSeconds });
        const refreshRequest = vi.fn().mockResolvedValue({ fresh: "data" });

        const result = await cacheResponse(ttlInSeconds, "test-key", refreshRequest);

        expect(result).toEqual(cachedData);
        expect(refreshRequest).toHaveBeenCalledTimes(1);
        await vi.waitFor(() => expect(cacheEngine.getFromCache("test-key")).toEqual({ date: expect.any(Date), data: { fresh: "data" } }));
      });
    });

    describe("when the cached entry is past its max age", () => {
      it.each([
        { ttlInSeconds: 6, ageInSeconds: 12 },
        { ttlInSeconds: 120, ageInSeconds: 240 },
        { ttlInSeconds: 3600, ageInSeconds: 3600 + 300 }
      ])("waits for a fresh value for a $ageInSeconds s old entry with a $ttlInSeconds s ttl", async ({ ttlInSeconds, ageInSeconds }) => {
        setup({ cachedAgeInSeconds: ageInSeconds });
        const refreshRequest = vi.fn().mockResolvedValue({ fresh: "data" });

        const result = await cacheResponse(ttlInSeconds, "test-key", refreshRequest);

        expect(result).toEqual({ fresh: "data" });
        expect(refreshRequest).toHaveBeenCalledTimes(1);
        expect(cacheEngine.getFromCache("test-key")).toEqual({ date: new Date(), data: { fresh: "data" } });
      });

      it("shares one refresh between concurrent callers", async () => {
        setup({ cachedAgeInSeconds: 240 });
        const refreshRequest = vi.fn().mockResolvedValue({ fresh: "data" });

        const results = await Promise.all([
          cacheResponse(120, "test-key", refreshRequest),
          cacheResponse(120, "test-key", refreshRequest),
          cacheResponse(120, "test-key", refreshRequest)
        ]);

        expect(results).toEqual([{ fresh: "data" }, { fresh: "data" }, { fresh: "data" }]);
        expect(refreshRequest).toHaveBeenCalledTimes(1);
      });

      it("rejects with the refresh error instead of serving the old entry", async () => {
        setup({ cachedAgeInSeconds: 240 });
        const refreshRequest = vi.fn().mockRejectedValue(new Error("Refresh failed"));

        await expect(cacheResponse(120, "test-key", refreshRequest)).rejects.toThrow("Refresh failed");
      });

      it("starts a new refresh on the next call after one fails", async () => {
        setup({ cachedAgeInSeconds: 240 });
        const refreshRequest = vi.fn().mockRejectedValueOnce(new Error("Refresh failed")).mockResolvedValue({ fresh: "data" });

        await expect(cacheResponse(120, "test-key", refreshRequest)).rejects.toThrow("Refresh failed");
        const result = await cacheResponse(120, "test-key", refreshRequest);

        expect(result).toEqual({ fresh: "data" });
        expect(refreshRequest).toHaveBeenCalledTimes(2);
      });

      it("joins a background refresh that is still running", async () => {
        const { cachedData } = setup({ cachedAgeInSeconds: 130 });
        let resolveRefresh!: (value: unknown) => void;
        const refreshRequest = vi.fn(() => new Promise(resolve => (resolveRefresh = resolve)));

        const staleResult = await cacheResponse(120, "test-key", refreshRequest);
        vi.setSystemTime(Date.now() + 120 * 1000);
        const pastMaxAgeResult = cacheResponse(120, "test-key", refreshRequest);
        resolveRefresh({ fresh: "data" });

        expect(staleResult).toEqual(cachedData);
        expect(await pastMaxAgeResult).toEqual({ fresh: "data" });
        expect(refreshRequest).toHaveBeenCalledTimes(1);
      });

      it("rejects when the background refresh it joined fails", async () => {
        setup({ cachedAgeInSeconds: 130 });
        let rejectRefresh!: (error: Error) => void;
        const refreshRequest = vi.fn(() => new Promise((_, reject) => (rejectRefresh = reject)));

        await cacheResponse(120, "test-key", refreshRequest);
        vi.setSystemTime(Date.now() + 120 * 1000);
        const pastMaxAgeResult = cacheResponse(120, "test-key", refreshRequest);
        rejectRefresh(new Error("Refresh failed"));

        await expect(pastMaxAgeResult).rejects.toThrow("Refresh failed");
      });
    });

    describe("when the payload has a known byte size", () => {
      it("byte-bounds Uint8Array payloads so they evict by bytes, not entry count", async () => {
        setup();
        const store = new MemoryCacheEngine({ maxTotalBytes: 1500, maxEntryBytes: 1500, name: "helpers-spec-byte-bounded" });

        await cacheResponse(60, "first", async () => new Uint8Array(1000), store);
        await cacheResponse(60, "second", async () => new Uint8Array(1000), store);

        expect(store.getFromCache("first")).toBeUndefined();
        expect(store.getFromCache("second")).toBeDefined();
      });

      it("returns a payload larger than maxEntryBytes without caching it", async () => {
        setup();
        const store = new MemoryCacheEngine({ maxEntryBytes: 500, name: "helpers-spec-oversized" });

        const result = await cacheResponse(60, "huge", async () => new Uint8Array(1000), store);

        expect(result).toEqual(new Uint8Array(1000));
        expect(store.getFromCache("huge")).toBeUndefined();
      });
    });
  });

  describe("Memoize decorator", () => {
    it("should create cache key from class and method name", () => {
      class TestClass {
        @Memoize()
        async testMethod() {
          return "test";
        }
      }

      const descriptor = Object.getOwnPropertyDescriptor(TestClass.prototype, "testMethod");

      expect(descriptor?.value).toBeDefined();
      expect(typeof descriptor?.value).toBe("function");
    });

    it("should use custom cache key when provided", () => {
      class TestClass {
        @Memoize({ key: "custom-key" })
        async testMethod() {
          return "test";
        }
      }

      const descriptor = Object.getOwnPropertyDescriptor(TestClass.prototype, "testMethod");

      expect(descriptor?.value).toBeDefined();
    });

    it("should include string and number arguments in cache key", async () => {
      setup();

      class TestClass {
        @Memoize()
        async testMethod(_arg1: string, _arg2: number) {
          return "test";
        }
      }

      const instance = new TestClass();
      await instance.testMethod("test", 123);
      await instance.testMethod("test", 456);

      const cacheKeys = cacheEngine.getKeys();
      expect(cacheKeys).toHaveLength(2);
      expect(cacheKeys).toContain("TestClass#testMethod#test#123");
      expect(cacheKeys).toContain("TestClass#testMethod#test#456");
    });

    it("includes boolean arguments in cache key", async () => {
      setup();

      class TestClass {
        @Memoize()
        async testMethod(_arg1: string, _arg2: boolean) {
          return "test";
        }
      }

      const instance = new TestClass();
      await instance.testMethod("test", true);
      await instance.testMethod("test", false);

      const cacheKeys = cacheEngine.getKeys();
      expect(cacheKeys).toHaveLength(2);
      expect(cacheKeys).toContain("TestClass#testMethod#test#true");
      expect(cacheKeys).toContain("TestClass#testMethod#test#false");
    });

    it("should filter out other types of arguments from cache key", async () => {
      setup();

      class TestClass {
        @Memoize()
        async testMethod(_arg1: string, _arg2: object) {
          return "test";
        }
      }

      const instance = new TestClass();
      await instance.testMethod("test", { test: "test1" });
      await instance.testMethod("test", { test: "test2" });

      const cacheKeys = cacheEngine.getKeys();
      expect(cacheKeys).toHaveLength(1);
      expect(cacheKeys).toContain("TestClass#testMethod#test");
    });

    describe("when maxEntries is set", () => {
      it("keeps entries out of the shared cache", async () => {
        setup();

        class TestClass {
          @Memoize({ maxEntries: 2 })
          async testMethod(_arg: string) {
            return "test";
          }
        }

        await new TestClass().testMethod("a");

        expect(cacheEngine.getKeys()).toHaveLength(0);
      });

      it("serves a cached entry without recomputing", async () => {
        setup();
        const compute = vi.fn().mockResolvedValue("test");

        class TestClass {
          @Memoize({ maxEntries: 2 })
          async testMethod(arg: string) {
            return compute(arg);
          }
        }

        const instance = new TestClass();
        await instance.testMethod("a");
        await instance.testMethod("a");

        expect(compute).toHaveBeenCalledTimes(1);
      });

      it("recomputes an entry evicted once maxEntries is exceeded", async () => {
        setup();
        const compute = vi.fn().mockResolvedValue("test");

        class TestClass {
          @Memoize({ maxEntries: 2 })
          async testMethod(arg: string) {
            return compute(arg);
          }
        }

        const instance = new TestClass();
        await instance.testMethod("a");
        await instance.testMethod("b");
        await instance.testMethod("c");
        await instance.testMethod("a");

        expect(compute).toHaveBeenCalledTimes(4);
        expect(compute).toHaveBeenNthCalledWith(4, "a");
      });
    });
  });

  describe(memoizeAsync.name, () => {
    it("registers its cache in the cache registry under the given name", () => {
      memoizeAsync(async () => "value", { name: "helpers-spec-memoize-async" });

      expect(cacheRegistry.getStats().map(stats => stats.name)).toContain("helpers-spec-memoize-async");
    });

    it("reports its cached entries as tracked bytes to the registry", async () => {
      const memoized = memoizeAsync(async () => "value", { name: "helpers-spec-memoize-async-bytes", cacheItemLimit: 4 });

      await memoized();

      const stats = cacheRegistry.getStats().find(stats => stats.name === "helpers-spec-memoize-async-bytes");
      expect(stats).toMatchObject({ entryCount: 1, maxEntries: 4, calculatedSizeBytes: NOMINAL_ENTRY_BYTES, maxTotalBytes: 4 * NOMINAL_ENTRY_BYTES });
    });

    it("should cache successful results and return the same promise", async () => {
      const fn = vi.fn().mockResolvedValue("result");
      const memoized = memoizeAsync(fn);

      const result1 = await memoized();
      const result2 = await memoized();

      expect(result1).toBe("result");
      expect(result2).toBe("result");
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it("should share the same promise for concurrent calls", async () => {
      let resolvePromise: (value: string) => void;
      const promise = new Promise<string>(resolve => {
        resolvePromise = resolve;
      });

      const fn = vi.fn().mockReturnValue(promise);
      const memoized = memoizeAsync(fn);

      const call1 = memoized();
      const call2 = memoized();
      const call3 = memoized();

      expect(fn).toHaveBeenCalledTimes(1);

      resolvePromise!("result");

      const results = await Promise.all([call1, call2, call3]);

      expect(results).toEqual(["result", "result", "result"]);
    });

    it("should not cache rejected promises", async () => {
      const error = new Error("Test error");
      const fn = vi.fn().mockRejectedValue(error);
      const memoized = memoizeAsync(fn);

      await expect(memoized()).rejects.toThrow("Test error");
      await expect(memoized()).rejects.toThrow("Test error");

      expect(fn).toHaveBeenCalledTimes(2);
    });

    it("should make new requests after a rejection", async () => {
      const error = new Error("Test error");
      const fn = vi.fn().mockRejectedValueOnce(error).mockResolvedValue("success");
      const memoized = memoizeAsync(fn);

      await expect(memoized()).rejects.toThrow("Test error");

      const result = await memoized();
      expect(result).toBe("success");
      expect(fn).toHaveBeenCalledTimes(2);
    });

    it("should cache results for different arguments separately", async () => {
      const fn = vi.fn((arg: string) => Promise.resolve(`result-${arg}`));
      const memoized = memoizeAsync(fn as unknown as (...args: unknown[]) => Promise<unknown>) as (arg: string) => Promise<string>;

      const result1 = await memoized("a");
      const result2 = await memoized("b");
      const result3 = await memoized("a");

      expect(result1).toBe("result-a");
      expect(result2).toBe("result-b");
      expect(result3).toBe("result-a");
      expect(fn).toHaveBeenCalledTimes(2);
    });

    it("should handle complex arguments correctly", async () => {
      const fn = vi.fn((arg1: string, arg2: number) => Promise.resolve(`${arg1}-${arg2}`));
      const memoized = memoizeAsync(fn as unknown as (...args: unknown[]) => Promise<unknown>) as (arg1: string, arg2: number) => Promise<string>;

      const result1 = await memoized("test", 123);
      const result2 = await memoized("test", 456);
      const result3 = await memoized("test", 123);

      expect(result1).toBe("test-123");
      expect(result2).toBe("test-456");
      expect(result3).toBe("test-123");
      expect(fn).toHaveBeenCalledTimes(2);
    });

    it("should handle concurrent calls with rejection correctly", async () => {
      const error = new Error("Concurrent error");
      const fn = vi.fn().mockRejectedValue(error);
      const memoized = memoizeAsync(fn);

      const call1 = memoized();
      const call2 = memoized();
      const call3 = memoized();

      await expect(Promise.all([call1, call2, call3])).rejects.toThrow("Concurrent error");

      expect(fn).toHaveBeenCalledTimes(1);
    });

    it("should return cached result immediately on subsequent calls", async () => {
      const fn = vi.fn().mockResolvedValue("cached");
      const memoized = memoizeAsync(fn);

      await memoized();
      const result = memoized();

      expect(result).resolves.toBe("cached");
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it("should preserve function signature and return type", async () => {
      const fn = async (x: number): Promise<string> => Promise.resolve(`result-${x}`);
      const memoized = memoizeAsync(fn as unknown as (...args: unknown[]) => Promise<unknown>) as (x: number) => Promise<string>;

      const result = await memoized(42);

      expect(result).toBe("result-42");
      expect(typeof result).toBe("string");
    });
  });

  function setup(input?: { cachedAgeInSeconds?: number }) {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: new Date("2026-11-07T12:00:00.000Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    cacheEngine.clearAllKeyInCache();

    const cachedData = { cached: "data" };
    if (input?.cachedAgeInSeconds !== undefined) {
      cacheEngine.storeInCache("test-key", { date: new Date(Date.now() - input.cachedAgeInSeconds * 1000), data: cachedData });
    }

    return { cachedData };
  }
});
