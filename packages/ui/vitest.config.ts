import { bunTestAlias } from "@akashnetwork/dev-config/vitest/bun-test-alias.mjs";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: bunTestAlias
  },
  test: {
    name: "ui",
    include: ["**/*.spec.tsx"],
    environment: "jsdom",
    setupFiles: ["./vitest-setup.ts"],
    css: {
      modules: {
        classNameStrategy: "non-scoped"
      }
    }
  }
});
