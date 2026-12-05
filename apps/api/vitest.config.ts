import { bunTestAlias } from "@akashnetwork/dev-config/vitest/bun-test-alias.mjs";
import { existsSync, readFileSync } from "fs";
import path from "path";
import swc, { type Options } from "unplugin-swc";
import { defineConfig } from "vitest/config";

import isolatedUnitTests from "./test/isolated-unit-tests.json";
import { localConfig } from "./test/services/local.config";
import tsconfig from "./tsconfig.build.json";

/** Set when a fork starts, so date specs run behind UTC and across DST without switching the process zone inside a timed test. */
const UNIT_TEST_TIMEZONE = "America/New_York";

/** Specs that assert Node's own Intl and error text. bun test skips them (pathIgnorePatterns in bunfig.toml), so vitest runs them on Node. */
const bunfigPathIgnorePatterns = /^pathIgnorePatterns = \[([^\]]*)\]/m.exec(readFileSync(path.resolve(__dirname, "bunfig.toml"), "utf8"))?.[1] ?? "";
const nodeEngineUnitTests = [...bunfigPathIgnorePatterns.matchAll(/"([^"]+)"/g)].map(([, spec]) => spec);
if (nodeEngineUnitTests.length === 0 || nodeEngineUnitTests.some(spec => !existsSync(path.resolve(__dirname, spec)))) {
  throw new Error("bunfig.toml pathIgnorePatterns must list the unit specs vitest runs on Node, each an existing file");
}

export default defineConfig({
  /** unplugin-swc turns Vite's TypeScript transform off with `esbuild: false`, which Vite 8 ignores, so Oxc would transpile every file SWC already did. */
  oxc: false,
  plugins: [
    swc.vite({
      jsc: {
        transform: {
          legacyDecorator: true,
          decoratorMetadata: true,
          // Critical for Sequelize decorators
          useDefineForClassFields: tsconfig.compilerOptions.useDefineForClassFields
        },
        parser: {
          syntax: "typescript",
          decorators: true
        },
        target: tsconfig.compilerOptions.target as Exclude<Options["jsc"], undefined>["target"]
      }
    })
  ],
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
    outputFile: {
      junit: "junit.xml"
    },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.spec.ts",
        "src/**/*.integration.ts",
        "src/**/*.d.ts",
        "src/**/index.ts",
        "src/*/routes/**/*.ts",
        "src/*/routers/**/*.ts",
        "src/*/http-schemas/**/*.ts",
        "src/routers/**/*.ts",
        "src/*/config/*.ts",
        "src/server.ts",
        "src/background-jobs-app.ts",
        "src/bootstrap-entry.ts",
        "src/console.ts",
        "src/swagger-gen-app.ts",
        "src/core/providers/postgres.provider.ts",
        "test/**/*"
      ],
      reportsDirectory: "./coverage"
    },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          isolate: false,
          include: ["src/**/*.spec.ts", "test/services/**/*.spec.ts"],
          exclude: [...isolatedUnitTests, ...nodeEngineUnitTests],
          env: { TZ: UNIT_TEST_TIMEZONE },
          setupFiles: ["./test/setup-unit-env.ts", "./test/setup-shared-unit-tests.ts"]
        }
      },
      {
        extends: true,
        test: {
          name: "unit-node",
          include: nodeEngineUnitTests,
          env: { TZ: UNIT_TEST_TIMEZONE },
          setupFiles: ["./test/setup-unit-env.ts", "./test/setup-shared-unit-tests.ts"]
        }
      },
      {
        extends: true,
        test: {
          name: "unit-isolated",
          include: isolatedUnitTests,
          env: { TZ: UNIT_TEST_TIMEZONE },
          setupFiles: ["./test/setup-unit-env.ts", "./test/setup-unit-tests.ts"]
        }
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["src/**/*.integration.ts", "test/services/**/*.integration.ts"],
          globalSetup: ["./test/global-setup-db.ts"],
          setupFiles: ["./test/setup-integration-env.ts", "./test/setup-integration-tests.ts"],
          testTimeout: 60_000,
          hookTimeout: 60_000
        }
      },
      {
        extends: true,
        test: {
          name: "functional",
          include: ["test/functional/**/*.spec.ts"],
          globalSetup: ["./test/global-setup-db.ts"],
          setupFiles: ["./test/setup-functional-env.ts", "./test/setup-functional-tests.ts"],
          testTimeout: 30_000,
          hookTimeout: 15_000,
          pool: "threads",
          maxWorkers: localConfig.FUNDING_WALLET_MNEMONIC ? 1 : undefined
        }
      },
      {
        extends: true,
        test: {
          name: "e2e",
          include: ["test/e2e/**/*.spec.ts"],
          setupFiles: ["./test/setup-e2e-env.ts"]
        }
      }
    ]
  }
});
