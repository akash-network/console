import { plugin } from "bun";
import { createHash } from "node:crypto";
import path from "node:path";

/** Mirrors vitest for bun test: resolve.alias from vitest.config.ts (the xterm mocks apply to every project here, though only the jsdom one imports xterm), and vitest's CSS handling (CSS imports load empty, CSS modules name classes `_<name>_<hash of path>`). */
const APP_ROOT = path.resolve(import.meta.dir, "../..");
const AUTH0_SESSION_DIR = path.join(path.dirname(require.resolve("@auth0/nextjs-auth0")), "session");
const MOCKS_DIR = path.join(import.meta.dir, "__mocks__");

const aliases: Record<string, string> = {
  "@auth0/nextjs-auth0/session": path.join(AUTH0_SESSION_DIR, "index.js"),
  "@auth0/nextjs-auth0/update-session": path.join(AUTH0_SESSION_DIR, "update-session.js"),
  "@xterm/xterm/css/xterm.css": path.join(MOCKS_DIR, "style.ts"),
  "@xterm/xterm": path.join(MOCKS_DIR, "xterm.ts"),
  "@xterm/addon-fit": path.join(MOCKS_DIR, "xterm-addon-fit.ts")
};

plugin({
  name: "deploy-web-vitest-resolve",
  setup(build) {
    build.onResolve({ filter: new RegExp(`^(${Object.keys(aliases).map(escapeRegExp).join("|")})$`) }, ({ path: specifier }) => ({ path: aliases[specifier] }));

    build.onLoad({ filter: /\.module\.css$/ }, ({ path: file }) => {
      const hash = createHash("sha1").update(path.relative(APP_ROOT, file)).digest("hex").slice(0, 6);
      return { loader: "js", contents: `export default new Proxy(Object.create(null), { get: (_, name) => \`_\${String(name)}_${hash}\` });` };
    });

    build.onLoad({ filter: /(?<!\.module)\.css$/ }, () => ({ loader: "js", contents: 'export default "";' }));
  }
});

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
