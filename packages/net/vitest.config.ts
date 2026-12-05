import { bunTestAlias } from "@akashnetwork/dev-config/vitest/bun-test-alias.mjs";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: bunTestAlias
  },
  test: {
    name: "net",
    include: ["**/*.spec.ts"],
    environment: "node"
  }
});
