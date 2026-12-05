import "@testing-library/jest-dom/vitest";

import { afterEach, beforeAll, vi } from "bun:test";
import { Blob } from "node:buffer";
import { randomUUID } from "node:crypto";
import { URL as NodeURL } from "node:url";

import { installZod3ErrorMessages } from "@src/lib/zod/zod3ErrorMessages/zod3ErrorMessages";

import { cleanup } from "@testing-library/react";

installZod3ErrorMessages();

const { setTimeout: setRealTimeout, clearTimeout: clearRealTimeout } = globalThis;
const MS_PER_FRAME = 1000 / 60;

Object.assign(globalThis, {
  // jsdom 20 ships a Blob without text() or arrayBuffer()
  Blob,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: requestFrameOnRealTimers,
  cancelAnimationFrame: (handle: number) => clearRealTimeout(handle)
});

/** Frames must not run on fake timers: jsdom loses a frame requested under them, and framer-motion then never animates again in the worker. */
function requestFrameOnRealTimers(callback: FrameRequestCallback) {
  return Number(setRealTimeout(() => callback(performance.now()), MS_PER_FRAME));
}

// jsdom 20 has no object URLs; bun's jsdom environment fills them with calls into a newer jsdom, so use the runtime's own
Object.assign(URL, { createObjectURL: NodeURL.createObjectURL, revokeObjectURL: NodeURL.revokeObjectURL });

// jsdom 20 ships crypto.getRandomValues but not crypto.randomUUID
if (typeof globalThis.crypto.randomUUID !== "function") {
  Object.defineProperty(globalThis.crypto, "randomUUID", { value: randomUUID, writable: true, configurable: true });
}

// Mock hasPointerCapture and scrollIntoView for jsdom compatibility with Radix UI
Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
  value: () => false,
  writable: true,
  configurable: true
});

Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
  value: () => {},
  writable: true,
  configurable: true
});

document.queryCommandSupported ??= () => false;

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation(query => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(), // Deprecated
      removeListener: vi.fn(), // Deprecated
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn()
    }))
  });
});

/**
 * Unit tests share a single jsdom window (`isolate: false` in vitest.config.ts), so a spec that navigates
 * (e.g. history.replaceState) leaks its URL into every spec that runs after it in the same worker.
 */
function restoreInitialLocation() {
  window.history.replaceState(null, "", "/");
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  restoreInitialLocation();
});
