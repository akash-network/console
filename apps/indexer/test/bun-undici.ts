import { mock } from "bun:test";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/**
 * Bun answers `import "undici"` with a built-in stub whose `Agent` its `fetch` ignores, so the `dispatcher` the provider fetch passes
 * (custom DNS lookup, self-signed certificates) would never be used. Node's global `fetch` is undici, so the real package stands in for both.
 */
const undici = await import(join(dirname(createRequire(import.meta.url).resolve("undici/package.json")), "index.js"));
mock.module("undici", () => undici);
globalThis.fetch = undici.fetch;
