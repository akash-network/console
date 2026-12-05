import { existsSync, readFileSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Options } from "tsup";

type Plugin = Required<Options>["plugins"][number];
type EsBuildPlugin = Required<Options>["esbuildPlugins"][number];

export const copyDrizzlePlugin: Plugin = {
  name: "copy-drizzle",
  async buildEnd() {
    const drizzleDir = "drizzle";
    const destDir = join("dist", drizzleDir);

    if (existsSync(drizzleDir)) {
      await fs.cp(drizzleDir, destDir, { recursive: true });
    }
  }
};

const prependEntrySideEffectsEsBuildPlugin = (options: { cwd: string; require: string[]; moduleType: "esm" | "cjs" }): EsBuildPlugin => ({
  name: "prepend-entry-side-effects",
  setup(build) {
    const importDep = options.moduleType === "esm" ? (moduleName: string) => `import "${moduleName}";` : (moduleName: string) => `require("${moduleName}");`;
    build.onEnd(async result => {
      const meta = result?.metafile;
      if (!meta) return;

      const SENTINEL = "// __PREPEND_ENTRY_SIDE_EFFECTS__\n";
      const prefix = SENTINEL + options.require.map(importDep).join("\n") + "\n";

      const outputFiles = (result.outputFiles || []).reduce(
        (acc, file) => acc.set(file.path, file),
        new Map<string, Exclude<typeof result.outputFiles, undefined>[number]>()
      );
      for (const [outFile, outInfo] of Object.entries(meta.outputs)) {
        if (!outInfo.entryPoint) continue;

        const entryOutputPath = join(options.cwd, outFile);
        const inMemoryFile = outputFiles.get(entryOutputPath);
        const src = inMemoryFile ? inMemoryFile.text : (await fs.readFile(entryOutputPath, "utf8")).toString();
        if (!src.startsWith(SENTINEL)) {
          if (inMemoryFile) {
            inMemoryFile.contents = Buffer.from(prefix + src);
          } else {
            await fs.writeFile(entryOutputPath, prefix + src, "utf8");
          }
        }
      }
    });
  }
});

export const applyDefaults = async ({ packageJson, prependEffectsToEntries, ...options }: ApplyDefaultsOptions): Promise<Options> => {
  const { noExternal, external } = await getExternalConfig(packageJson);
  const moduleType = packageJson.type === "module" ? "esm" : "cjs";

  return {
    sourcemap: true,
    clean: true,
    outDir: "dist",
    splitting: true,
    bundle: true,
    platform: "node",
    format: [moduleType],
    ...options,
    noExternal: [...noExternal, ...(options.noExternal ?? [])],
    external: [...external, ...(options.external ?? [])],
    define: {
      ...options.define,
      "process.env.APP_VERSION": JSON.stringify(packageJson.version)
    },
    esbuildOptions(options) {
      options.metafile = options.metafile || !!prependEffectsToEntries;
    },
    esbuildPlugins: [
      prependEffectsToEntries &&
        prependEntrySideEffectsEsBuildPlugin({
          require: prependEffectsToEntries,
          cwd: process.cwd(),
          moduleType
        }),
      ...(options.esbuildPlugins ?? [])
    ].filter(Boolean) as EsBuildPlugin[],
    swc: {
      jsc: {
        keepClassNames: true,
        ...options.swc?.jsc,
        transform: {
          useDefineForClassFields: false,
          ...options.swc?.jsc?.transform
        }
      }
    } as Options["swc"]
  };
};

interface ApplyDefaultsOptions extends Options {
  packageJson: Record<string, any>;
  prependEffectsToEntries?: string[];
}

interface App {
  dir: string;
  dependencies: Record<string, string>;
}

export async function getExternalConfig(packageJson: Record<string, any>, packageDir = process.cwd(), app?: App) {
  const deps = { ...packageJson.dependencies, ...packageJson.peerDependencies };
  const bundlingApp = app ?? { dir: packageDir, dependencies: deps };
  const bundledDeps = new Set<string>();
  const externalDeps = new Set<string>();

  for (const dep of Object.keys(deps)) {
    const isInternal = dep !== "@akashnetwork/env-loader" && dep.startsWith("@akashnetwork/") && packageJson.dependencies[dep] === "*";
    if (!isInternal) {
      if (!bundledDeps.has(dep)) {
        externalDeps.add(dep);
      }
      continue;
    }

    bundledDeps.add(dep);

    const depDir = findInstalledPackageDir(packageDir, dep);
    if (!depDir) {
      throw new Error(`Cannot find internal package "${dep}" from ${packageDir}`);
    }
    const pkgJson = JSON.parse(await fs.readFile(join(depDir, "package.json"), "utf8"));
    const depConfig = await getExternalConfig(pkgJson, depDir, bundlingApp);
    depConfig.noExternal.forEach(d => bundledDeps.add(d));

    depConfig.external.forEach(nestedDep => {
      const ownCopyDir = join(depDir, "node_modules", nestedDep);
      const needsBundling = existsSync(ownCopyDir) && !isSameVersionAsAppDependency(bundlingApp, nestedDep, ownCopyDir);

      if (needsBundling) {
        bundledDeps.add(nestedDep);
        externalDeps.delete(nestedDep);
        console.warn(
          `\x1b[33mWARN\x1b[0m: Bundling "${nestedDep}" internal package dependency of "${dep}" inside app. Use "bun pm why ${nestedDep}" to check why it's not hoisted.`
        );
      } else if (!bundledDeps.has(nestedDep)) {
        externalDeps.add(nestedDep);
      }
    });
  }

  return { noExternal: [...bundledDeps], external: [...externalDeps] };
}

/** Bundling a copy the app also loads externally creates a second instance at runtime, which breaks libraries like zod that @hono/zod-openapi extends in place. */
function isSameVersionAsAppDependency(app: App, dependency: string, otherCopyDir: string): boolean {
  if (!(dependency in app.dependencies)) {
    return false;
  }

  const appCopyDir = findInstalledPackageDir(app.dir, dependency);
  return !!appCopyDir && readPackageVersion(appCopyDir) === readPackageVersion(otherCopyDir);
}

function findInstalledPackageDir(fromDir: string, packageName: string): string | undefined {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", packageName);
    if (existsSync(join(candidate, "package.json"))) {
      return realpathSync(candidate);
    }
    if (dirname(dir) === dir) {
      return undefined;
    }
  }
}

function readPackageVersion(packageDir: string): string {
  return JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")).version;
}
