import { bunTestAlias } from "@akashnetwork/dev-config/vitest/bun-test-alias.mjs";
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      ...bunTestAlias,
      "@/": path.resolve("./src") + "/"
    }
  },
  test: {
    environment: "node",
    include: ["src/**/*.spec.ts"]
  }
});
