import { describe, expect, it, onTestFinished, vi } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { getExternalConfig } from "./tsup-plugins.ts";

describe(getExternalConfig.name, () => {
  it("bundles internal packages and keeps third-party dependencies external", async () => {
    const { appDir } = setup({
      internalPackages: { "@akashnetwork/logging": { dependencies: { pino: "^9.5.0" } } },
      installed: { "node_modules/pino": "9.5.0" }
    });

    const config = await getExternalConfig({ dependencies: { "@akashnetwork/logging": "*", hono: "^4.0.0" } }, appDir);

    expect(config).toEqual({ noExternal: ["@akashnetwork/logging"], external: ["pino", "hono"] });
  });

  it("keeps a dependency external when the app has the same version installed as the internal package's own copy", async () => {
    const { appDir, warn } = setup({
      internalPackages: { "@akashnetwork/logging": { dependencies: { zod: "^4.6.7" } } },
      installed: { "packages/logging/node_modules/zod": "4.6.7", "apps/app/node_modules/zod": "4.6.7", "node_modules/zod": "3.24.4" }
    });

    const config = await getExternalConfig({ dependencies: { "@akashnetwork/logging": "*", zod: "^4.6.7" } }, appDir);

    expect(config).toEqual({ noExternal: ["@akashnetwork/logging"], external: ["zod"] });
    expect(warn).not.toHaveBeenCalled();
  });

  it("bundles the internal package's own copy when the app has a different version installed", async () => {
    const { appDir, warn } = setup({
      internalPackages: { "@akashnetwork/http-sdk": { dependencies: { "date-fns": "^4.1.0" } } },
      installed: { "packages/http-sdk/node_modules/date-fns": "4.1.0", "apps/app/node_modules/date-fns": "2.30.0" }
    });

    const config = await getExternalConfig({ dependencies: { "date-fns": "^2.29.2", "@akashnetwork/http-sdk": "*" } }, appDir);

    expect(config).toEqual({ noExternal: ["@akashnetwork/http-sdk", "date-fns"], external: [] });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Bundling "date-fns" internal package dependency of "@akashnetwork/http-sdk"'));
  });

  it("bundles the internal package's own copy when the app does not depend on it", async () => {
    const { appDir } = setup({
      internalPackages: { "@akashnetwork/logging": { dependencies: { pino: "^9.5.0" } } },
      installed: { "packages/logging/node_modules/pino": "9.5.0", "node_modules/pino": "9.5.0" }
    });

    const config = await getExternalConfig({ dependencies: { "@akashnetwork/logging": "*" } }, appDir);

    expect(config).toEqual({ noExternal: ["@akashnetwork/logging", "pino"], external: [] });
  });

  it("bundles the internal package's own copy when the app declares the dependency but has no copy installed", async () => {
    const { appDir } = setup({
      internalPackages: { "@akashnetwork/logging": { dependencies: { zod: "^4.6.7" } } },
      installed: { "packages/logging/node_modules/zod": "4.6.7" }
    });

    const config = await getExternalConfig({ dependencies: { "@akashnetwork/logging": "*", zod: "^4.6.7" } }, appDir);

    expect(config).toEqual({ noExternal: ["@akashnetwork/logging", "zod"], external: [] });
  });

  it("bundles internal packages that other internal packages depend on", async () => {
    const { appDir } = setup({
      internalPackages: {
        "@akashnetwork/http-sdk": { dependencies: { "@akashnetwork/logging": "*", axios: "^1.0.0" } },
        "@akashnetwork/logging": { dependencies: { pino: "^9.5.0" } }
      },
      installed: { "node_modules/pino": "9.5.0", "node_modules/axios": "1.0.0" }
    });

    const config = await getExternalConfig({ dependencies: { "@akashnetwork/http-sdk": "*" } }, appDir);

    expect(config.noExternal.sort()).toEqual(["@akashnetwork/http-sdk", "@akashnetwork/logging"]);
    expect(config.external.sort()).toEqual(["axios", "pino"]);
  });

  it("keeps a nested internal package's own copy external when the app has the same version installed", async () => {
    const { appDir, warn } = setup({
      internalPackages: {
        "@akashnetwork/instrumentation": { dependencies: { "@akashnetwork/logging": "*" } },
        "@akashnetwork/logging": { dependencies: { zod: "^4.6.7" } }
      },
      installed: { "packages/logging/node_modules/zod": "4.6.7", "apps/app/node_modules/zod": "4.6.7" }
    });

    const config = await getExternalConfig({ dependencies: { "@akashnetwork/instrumentation": "*", zod: "^4.6.7" } }, appDir);

    expect(config.noExternal.sort()).toEqual(["@akashnetwork/instrumentation", "@akashnetwork/logging"]);
    expect(config.external).toEqual(["zod"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not also mark a dependency external once another internal package's own copy is bundled", async () => {
    const { appDir } = setup({
      internalPackages: {
        "@akashnetwork/logging": { dependencies: { pino: "^9.5.0" } },
        "@akashnetwork/instrumentation": { dependencies: { pino: "^9.5.0" } }
      },
      installed: { "packages/logging/node_modules/pino": "9.5.0", "node_modules/pino": "9.4.0" }
    });

    const config = await getExternalConfig({ dependencies: { "@akashnetwork/logging": "*", "@akashnetwork/instrumentation": "*" } }, appDir);

    expect(config).toEqual({ noExternal: ["@akashnetwork/logging", "pino", "@akashnetwork/instrumentation"], external: [] });
  });

  it("keeps env-loader and internal packages pinned to a version external", async () => {
    const { appDir } = setup({ internalPackages: {}, installed: {} });

    const config = await getExternalConfig({ dependencies: { "@akashnetwork/env-loader": "*", "@akashnetwork/chain-sdk": "1.0.0" } }, appDir);

    expect(config).toEqual({ noExternal: [], external: ["@akashnetwork/env-loader", "@akashnetwork/chain-sdk"] });
  });

  it("throws when an internal package is not installed", async () => {
    const { appDir } = setup({ internalPackages: {}, installed: {} });

    await expect(getExternalConfig({ dependencies: { "@akashnetwork/missing": "*" } }, appDir)).rejects.toThrow(
      `Cannot find internal package "@akashnetwork/missing" from ${appDir}`
    );
  });

  function setup(input: { internalPackages: Record<string, { dependencies: Record<string, string> }>; installed: Record<string, string> }) {
    const rootDir = mkdtempSync(join(tmpdir(), "tsup-plugins-"));
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }));
    const appDir = join(rootDir, "apps/app");
    mkdirSync(appDir, { recursive: true });

    for (const [name, packageJson] of Object.entries(input.internalPackages)) {
      const packageDir = join(rootDir, "packages", name.replace("@akashnetwork/", ""));
      writeJson(join(packageDir, "package.json"), { name, ...packageJson });
      mkdirSync(join(rootDir, "node_modules/@akashnetwork"), { recursive: true });
      symlinkSync(packageDir, join(rootDir, "node_modules", name));
    }

    for (const [path, version] of Object.entries(input.installed)) {
      writeJson(join(rootDir, path, "package.json"), { version });
    }

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());

    return { appDir, warn };
  }

  function writeJson(path: string, content: object) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(content));
  }
});
