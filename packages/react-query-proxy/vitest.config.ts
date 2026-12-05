import { bunTestAlias } from "@akashnetwork/dev-config/vitest/bun-test-alias.mjs";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: bunTestAlias
  },
  test: {
    name: "react-query-proxy",
    include: ["**/src/**/*.spec.ts"],
    environment: "node"
  }
});
