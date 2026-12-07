import { bunTestAlias } from "@akashnetwork/dev-config/vitest/bun-test-alias.mjs";
import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      ...bunTestAlias,
      "@src": path.resolve(__dirname, "./src"),
      "@test": path.resolve(__dirname, "./test")
    }
  },
  test: {
    environment: "node",
    globals: false,
    testTimeout: 10_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.spec.ts", "src/**/*.d.ts", "src/server.ts", "src/**/index.ts"],
      reportsDirectory: "./coverage"
    },
    reporters: ["default", "junit"],
    outputFile: { junit: "junit.xml" },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.spec.ts"]
        }
      },
      {
        extends: true,
        test: {
          env: {
            ALLOW_PROXY_TO_LOCAL_NETWORK: "true"
          },
          name: "functional",
          include: ["test/functional/**/*.spec.ts"],
          testTimeout: 60_000,
          hookTimeout: 30_000
        }
      },
      {
        extends: true,
        test: {
          name: "e2e",
          include: ["test/e2e/**/*.spec.ts"]
        }
      }
    ]
  }
});
