import { fileURLToPath } from "node:url";

/** Spread into a vitest config's resolve.alias so the suites vitest still runs can import from bun:test (see bun-test.ts). */
export const bunTestAlias = { "bun:test": fileURLToPath(new URL("./bun-test.ts", import.meta.url)) };
