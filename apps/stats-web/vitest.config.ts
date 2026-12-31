import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@/": path.resolve("./src") + "/"
    }
  },
  test: {
    environment: "node",
    include: ["src/**/*.spec.ts"],
    outputFile: { junit: "junit.xml" },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.spec.ts", "src/**/index.ts", "src/types/**"]
    }
  }
});
