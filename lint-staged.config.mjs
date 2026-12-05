// @ts-check
import { existsSync } from "node:fs";
import path from "node:path";

const gitRoot = process.cwd();

/**
 * Nearest ancestor (including the file's own directory) that owns an eslint.config.mjs, defaulting to the repo root.
 */
function findOwningEslintConfig(absoluteFile) {
  let dir = path.dirname(absoluteFile);
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, "eslint.config.mjs");
    if (existsSync(candidate)) return candidate;
    if (dir === gitRoot) break;
    dir = path.dirname(dir);
  }
  return path.join(gitRoot, "eslint.config.mjs");
}

const toArg = file => JSON.stringify(path.relative(gitRoot, file));

const bunCanary = path.join(gitRoot, "script", "bun-canary");

/**
 * Runs bun lint from the owning config's directory because the shared import resolver reads `./tsconfig.json` relative to
 * cwd, so linting from the git root stops resolving `@src` aliases and silently drops every rule that follows them.
 */
function eslintCommandsByOwningConfig(files) {
  const filesByConfig = new Map();
  for (const file of files) {
    const config = findOwningEslintConfig(file);
    filesByConfig.set(config, [...(filesByConfig.get(config) ?? []), file]);
  }
  return [...filesByConfig].map(([config, group]) => {
    const configDir = path.dirname(config);
    const args = group.map(file => JSON.stringify(path.relative(configDir, file))).join(" ");
    return `sh -c 'bin="$1"; cd "$2" || exit 1; shift 2; exec "$bin" lint --no-script --fix --quiet "$@"' sh ${JSON.stringify(bunCanary)} ${JSON.stringify(configDir)} ${args}`;
  });
}

export default {
  "*": "secretlint --no-glob",
  "*.{mjs,js,jsx,ts,tsx}": files => [...eslintCommandsByOwningConfig(files), `script/bun-canary fmt --no-script ${files.map(toArg).join(" ")}`],
  "package.json": "bunx sort-package-json",
  "bun.lock,**/*/package.json": "bun install --frozen-lockfile --ignore-scripts > /dev/null",
  "./packages/ui/**/*.ts": "bun run --cwd packages/ui validate:types",
  "./packages/net/**/*.ts": "bun run --cwd packages/net validate:types",
  "./packages/network-store/**/*.ts": "bun run --cwd packages/network-store validate:types",
  "./packages/http-sdk/**/*.ts": "bun run --cwd packages/http-sdk validate:types",
  "./packages/logging/**/*.ts": "bun run --cwd packages/logging validate:types",
  "./packages/drizzle-ability/**/*.ts": "bun run --cwd packages/drizzle-ability validate:types",
  "./packages/database/**/*.ts": "bun run --cwd packages/database validate:types"
};
