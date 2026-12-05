/**
 * What vitest loads for `bun:test`: specs import from bun:test, and the suites vitest still runs (the ones that need
 * Postgres, and Stryker's mutation runs) get vitest's equivalents through this alias.
 */
import { vi } from "vitest";

export { afterAll, afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, it, onTestFinished, test, vi } from "vitest";
export type { Mock, MockedFunction, MockedObject, MockInstance } from "vitest";

export const mock = vi.fn;
export const spyOn = vi.spyOn;
export const jest = vi;
export const setSystemTime = (now?: Date | number) => (now === undefined ? vi.useRealTimers() : vi.setSystemTime(now));
