import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");

const REPLACED_BY_BUN = /^(jest|ts-jest|@types\/jest|vitest-mock-extended|jest-mock-extended|prettier|prettier-plugin-.*|eslint-config-next|ts-node)$/;
const NPM_FILES = /^(package-lock\.json|yarn\.lock|\.npmrc)$/;

const workspaces = ["", ...["apps", "packages"].flatMap(dir => readdirSync(join(root, dir)).map(name => `${dir}/${name}`))].filter(dir =>
  readdirSync(join(root, dir)).includes("package.json")
);

const gitFiles = (pattern: RegExp) =>
  Bun.spawnSync(["git", "ls-files"], { cwd: root })
    .stdout.toString()
    .split("\n")
    .filter(file => pattern.test(file));

describe("toolchain", () => {
  it.each(workspaces)("%s lists no package that bun replaces", dir => {
    const pkg = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies });

    expect(names.filter(name => REPLACED_BY_BUN.test(name))).toEqual([]);
  });

  it.each(workspaces)("%s keeps bun's runtime globals out of its type-checks", dir => {
    const pkg = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));

    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })).not.toContain("@types/bun");
  });

  it.each(workspaces)("%s has no npm or yarn lockfile or config", dir => {
    expect(readdirSync(join(root, dir)).filter(file => NPM_FILES.test(file))).toEqual([]);
  });

  it("imports test APIs from bun:test, or from vitest only where vitest has to hoist vi.mock", () => {
    const specs = gitFiles(/\.(spec|integration)\.tsx?$/);
    const offenders = specs.filter(file => {
      const source = readFileSync(join(root, file), "utf8");
      const fromVitest = /^import [^;]+ from "vitest";/m.test(source);
      const needsVitestHoisting = /vi\.(mock|hoisted|importActual|doMock|unmock)\(/.test(source);
      return /^import [^;]+ from "vitest-mock-extended";/m.test(source) || (fromVitest && !needsVitestHoisting);
    });

    expect(offenders).toEqual([]);
  });

  it("imports from vitest wherever vitest runs a suite that hoists vi.mock", () => {
    // vitest hoists vi.mock and vi.hoisted only when they are imported from the literal "vitest"; through the bun:test
    // alias the suite fails to load. Database suites (*.integration.ts) and functional specs always run on vitest.
    const vitestSuites = gitFiles(/(\.integration\.tsx?|\/test\/functional\/.+\.spec\.tsx?)$/);
    const offenders = vitestSuites.filter(file => {
      const source = readFileSync(join(root, file), "utf8");
      return /vi\.(mock|hoisted|doMock|unmock)\(/.test(source) && !/^import [^;]+ from "vitest";/m.test(source);
    });

    expect(offenders).toEqual([]);
  });

  it("runs no npm or npx in CI", () => {
    const offenders = gitFiles(/^\.github\/(workflows|actions)\/.*\.ya?ml$/).filter(file =>
      /(^|[\s;&|(])(npm|npx)\s/m.test(readFileSync(join(root, file), "utf8"))
    );

    expect(offenders).toEqual([]);
  });

  it("runs lint, fmt and test on the bun that packageManager pins, the same in every image", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const pinned = pkg.packageManager.replace(/^bun@/, "");
    const images = ["Dockerfile.nextjs", "Dockerfile.node"].map(file => readFileSync(join(root, "packages/docker", file), "utf8"));

    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.devDependencies.bun).toBeUndefined();
    expect(pkg.overrides["bun-types"]).toBe(pinned);
    images.forEach(image => expect(image).toContain(`oven/bun:${pinned}-alpine`));
  });
});
