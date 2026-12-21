import https from "node:https";
import { dirname, join } from "path";

/**
 * bun test preload that makes modules load the way they do under Node and vitest. It sits in dev-config, outside every
 * workspace tsconfig, because it uses Bun's runtime globals, and those must not reach the type-checks of code that runs on Node.
 *
 * Bun emits `design:*` decorator metadata as `typeof X === "undefined" ? Object : X` inside real ES modules, which breaks in two ways that
 * vitest's SWC + module-runner transform never hits:
 * - in an import cycle (sequelize models, services that inject each other) `typeof X` on a binding still in its TDZ throws a ReferenceError;
 * - an import whose name is only a type but appears in a decorated signature is kept, so linking fails with "Export named 'X' not found".
 * This rewrites each metadata reference to a lazy namespace read that falls back to `Object`, and lets bun elide the imports nothing reads,
 * which is what the vitest run gets.
 *
 * Bun's `https.request` builds its request through the public `http.ClientRequest`, which nock replaces and reads as plain http unless the
 * options carry `proto`, so a `nock("https://...")` scope never matches; Node's `https.request` never reaches that override.
 *
 * jose and stripe send the `bun` export condition to their WebCrypto builds, which reject the node:crypto KeyObjects the API hands jose and
 * cannot sign stripe webhooks synchronously; on Node the API loads their Node builds, so the tests do too.
 */
const transpiler = new Bun.Transpiler({
  loader: "ts",
  tsconfig: JSON.stringify({ compilerOptions: { experimentalDecorators: true, emitDecoratorMetadata: true, useDefineForClassFields: false } })
});

/** A second pass as TypeScript drops the imports nothing reads once the metadata no longer names them, as TypeScript import elision does. */
const elideUnusedImports = new Bun.Transpiler({ loader: "ts", trimUnusedImports: true });

const NODE_BUILDS = { jose: "dist/node/esm/index.js", stripe: "esm/stripe.esm.node.js" };

/** Workspaces that don't install a package skip its redirect. */
function nodeBuildOf(name: string, nodeBuild: string) {
  try {
    return join(dirname(Bun.resolveSync(`${name}/package.json`, process.cwd())), nodeBuild);
  } catch {
    return undefined;
  }
}

const META_REF = /typeof ([\w$]+) === "undefined" \? Object : \1\b/g;
const NAMED_IMPORT = /^import \{([^}]*)\} from ("[^"]+");$/gm;
const HELPER = "const __designType = (read) => { try { return read() ?? Object; } catch { return Object; } };\n";

Bun.plugin({
  name: "node-parity",
  setup(build) {
    for (const [name, nodeBuild] of Object.entries(NODE_BUILDS)) {
      const path = nodeBuildOf(name, nodeBuild);
      if (path) build.onResolve({ filter: new RegExp(`^${name}$`) }, () => ({ path }));
    }

    build.onLoad({ filter: /^(?!.*\/node_modules\/).*\.ts$/ }, async ({ path }) => {
      const source = await Bun.file(path).text();
      if (!/^\s*@[\w$]/m.test(source)) return { contents: source, loader: "ts" };

      const transpiled = transpiler.transformSync(source);
      const imports = new Map<string, { source: string; imported: string }>();
      for (const [, specifiers, from] of transpiled.matchAll(NAMED_IMPORT)) {
        for (const specifier of specifiers
          .split(",")
          .map(part => part.trim())
          .filter(Boolean)) {
          const [imported, local = imported] = specifier.split(/\s+as\s+/);
          imports.set(local, { source: from, imported });
        }
      }

      const namespaces = new Map<string, string>();
      const namespaceFor = (from: string) => namespaces.get(from) ?? namespaces.set(from, `__designTypes${namespaces.size}`).get(from)!;
      const code = transpiled.replace(META_REF, (_, name: string) => {
        const imported = imports.get(name);
        return imported ? `__designType(() => ${namespaceFor(imported.source)}.${imported.imported})` : `__designType(() => ${name})`;
      });

      const namespaceImports = [...namespaces].map(([from, alias]) => `import * as ${alias} from ${from};\n`).join("");
      return { contents: elideUnusedImports.transformSync(namespaceImports + HELPER + code), loader: "js" };
    });
  }
});

for (const method of ["request", "get"] as const) {
  const send = https[method] as (...args: unknown[]) => unknown;
  (https as Record<typeof method, unknown>)[method] = function (this: unknown, ...args: unknown[]) {
    const optionsAt = typeof args[0] === "string" || args[0] instanceof URL ? 1 : 0;
    const options = args[optionsAt];
    if (typeof options === "function" || options === undefined) args.splice(optionsAt, 0, { proto: "https" });
    else args[optionsAt] = { proto: "https", ...(options as object) };
    return send.apply(this, args);
  };
}
