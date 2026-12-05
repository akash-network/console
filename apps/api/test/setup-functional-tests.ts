import "reflect-metadata";

import { afterAll, afterEach, beforeAll, beforeEach, expect } from "bun:test";
import { container } from "tsyringe";

import { cacheEngine } from "@src/caching/helpers";
import MemoryCacheEngine from "@src/caching/memoryCacheEngine";
import { RAW_APP_CONFIG } from "@src/core/providers/raw-app-config.provider";
import { cacheKeyPatternToRegExp } from "./services/cache-key-pattern";
import { TestDatabaseService } from "./services/test-database.service";

const testPath = expect.getState().testPath;
const dbService = new TestDatabaseService(testPath!);

/**
 * Test helper for targeted cache invalidation
 * @param keyOrPrefix - Specific key or prefix to clear. If not provided, clears all cache.
 */
export function clearCache(keyOrPrefix?: string) {
  if (!keyOrPrefix) {
    MemoryCacheEngine.clearAllCaches();
  } else if (keyOrPrefix.includes("*")) {
    const matcher = cacheKeyPatternToRegExp(keyOrPrefix);
    cacheEngine
      .getKeys()
      .filter(key => matcher.test(key))
      .forEach(key => cacheEngine.clearByKey(key));
  } else {
    // Check if it's a prefix by looking for keys that start with it
    const keys = cacheEngine.getKeys();
    const isPrefix = keys.some((key: string) => key.startsWith(keyOrPrefix) && key !== keyOrPrefix);

    if (isPrefix) {
      cacheEngine.clearByPrefix(keyOrPrefix);
    } else {
      cacheEngine.clearByKey(keyOrPrefix);
    }
  }
}

container.register(RAW_APP_CONFIG, { useValue: process.env });

beforeAll(async () => {
  MemoryCacheEngine.clearAllCaches();
  await dbService.setup();
}, 20000);

afterAll(async () => {
  try {
    await container.dispose();
  } catch {
    // could be disposed in tests
  }
  await dbService.teardown();
  MemoryCacheEngine.clearAllCaches();
}, 20000);

beforeEach(() => {
  MemoryCacheEngine.clearAllCaches();
});

afterEach(() => {
  MemoryCacheEngine.clearAllCaches();
});

expect.extend({
  toBeTypeOrNull(received: unknown, type: StringConstructor) {
    try {
      expect(received).toEqual(expect.any(type));
      return {
        message: () => `Ok`,
        pass: true
      };
    } catch {
      return received === null
        ? {
            message: () => `Ok`,
            pass: true
          }
        : {
            message: () => `expected ${received} to be ${type} type or null`,
            pass: false
          };
    }
  },

  dateTimeZ(received: unknown) {
    const pattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})Z$/;
    const pass = pattern.test(String(received));

    return {
      pass,
      message: () => `expected ${received} to be a UTC datetime string with milliseconds`
    };
  }
});
