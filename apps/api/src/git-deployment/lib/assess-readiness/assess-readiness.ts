export const READINESS_SEVERITIES = ["error", "warning", "info"] as const;

export const READINESS_CODES = [
  "no_buildpack",
  "rust_unsupported",
  "python_no_dependency_file",
  "python_no_procfile",
  "node_no_lockfile",
  "node_no_start",
  "lfs_files",
  "submodules"
] as const;

type ReadinessSeverity = (typeof READINESS_SEVERITIES)[number];

type ReadinessCode = (typeof READINESS_CODES)[number];

export type ReadinessFinding = { code: ReadinessCode; severity: ReadinessSeverity; message: string };

export const APP_DIRECTORY_READ_FILES = ["package.json", "requirements.txt", "pyproject.toml", "Procfile", ".gitattributes"] as const;

/** Git reads these at the top of the repository, whichever directory the App is built from. */
export const REPOSITORY_ROOT_READ_FILES = [".gitattributes", ".gitmodules"] as const;

export type ReadinessReadFile = (typeof APP_DIRECTORY_READ_FILES)[number] | (typeof REPOSITORY_ROOT_READ_FILES)[number];

/** `files` names what is directly in the App's directory; a file listed there whose content is missing could not be read and yields no finding. */
export type ReadinessInput = { files: readonly string[]; contents: Partial<Record<ReadinessReadFile, string>> };

type Buildpack = "python" | "ruby" | "java" | "scala" | "go" | "php" | "dotnet" | "nodejs";

/** Mirrors the detection order of heroku/builder:24, where the first group whose buildpacks all pass builds the App. */
const BUILDPACK_DETECTION_ORDER: ReadonlyArray<{ buildpack: Buildpack; detects: (files: ReadonlySet<string>) => boolean }> = [
  { buildpack: "python", detects: files => PYTHON_PROJECT_FILES.some(file => files.has(file)) },
  { buildpack: "ruby", detects: files => files.has("Gemfile") || files.has("Gemfile.lock") },
  { buildpack: "java", detects: files => JAVA_PROJECT_FILES.some(file => files.has(file)) },
  { buildpack: "scala", detects: files => [...files].some(file => file.endsWith(".sbt")) },
  { buildpack: "go", detects: files => files.has("go.mod") },
  { buildpack: "php", detects: files => files.has("composer.json") },
  { buildpack: "dotnet", detects: files => [...files].some(file => DOTNET_EXTENSIONS.some(extension => file.endsWith(extension))) },
  { buildpack: "nodejs", detects: files => NODE_ENTRY_FILES.some(file => files.has(file)) }
];

const PYTHON_PROJECT_FILES = [
  ".python-version",
  "__init__.py",
  "app.py",
  "main.py",
  "manage.py",
  "pdm.lock",
  "Pipfile",
  "Pipfile.lock",
  "poetry.lock",
  "pyproject.toml",
  "requirements.txt",
  "runtime.txt",
  "server.py",
  "setup.cfg",
  "setup.py",
  "uv.lock",
  "requeriments.txt",
  "requirement.txt",
  "requirements",
  "requirements.text",
  "Requirements.txt",
  "requirements.txt.txt",
  "requirments.txt"
];
const PYTHON_DEPENDENCY_FILES = ["requirements.txt", "poetry.lock", "uv.lock"];
const JAVA_PROJECT_FILES = [
  ...["xml", "atom", "clj", "groovy", "rb", "scala", "yaml", "yml"].map(extension => `pom.${extension}`),
  "build.gradle",
  "settings.gradle",
  "build.gradle.kts",
  "settings.gradle.kts"
];
const DOTNET_EXTENSIONS = [".sln", ".slnx", ".csproj", ".vbproj", ".fsproj", ".cs"];
const NODE_ENTRY_FILES = ["package.json", "server.js", "index.js"];
const NODE_DEFAULT_SCRIPTS = ["server.js", "index.js"];
const NODE_LOCKFILES = ["package-lock.json", "yarn.lock", "pnpm-lock.yaml"];

/** Probe files are untrusted and up to 256 KB, so they are read line by line without backtracking regexes, and longer lines are skipped. */
const MAX_PROBE_LINE_LENGTH = 2048;
const FETCHABLE_SUBMODULE_URL = /^"?(https:\/\/|\.\.?\/)/i;

/** Decides from file names and contents alone what the build and the App will run into; the repository is untrusted, so nothing is executed. */
export function assessReadiness({ files, contents }: ReadinessInput): ReadinessFinding[] {
  const present = new Set(files);
  const buildpack = BUILDPACK_DETECTION_ORDER.find(({ detects }) => detects(present))?.buildpack;

  return [...buildFindingsOf(buildpack, present, contents), ...lfsFindingsOf(contents[".gitattributes"]), ...submoduleFindingsOf(contents[".gitmodules"])];
}

function buildFindingsOf(buildpack: Buildpack | undefined, present: ReadonlySet<string>, contents: ReadinessInput["contents"]): ReadinessFinding[] {
  if (!buildpack) return [unbuildableFindingOf(present)];
  if (buildpack === "python") return pythonFindingsOf(present, contents.Procfile);
  if (buildpack === "ruby") return present.has("Gemfile.lock") ? [] : [rubyNoLockfileFinding()];
  if (buildpack === "nodejs") return present.has("package.json") ? nodeFindingsOf(present, contents) : [unbuildableFindingOf(present)];

  return [];
}

function rubyNoLockfileFinding(): ReadinessFinding {
  return error("no_buildpack", "Ruby apps need a Gemfile.lock to build. Run bundle install and commit the lockfile, or the build will fail.");
}

/** The Node.js buildpack also claims a lone server.js or index.js, then fails its build for want of a package.json. */
function unbuildableFindingOf(present: ReadonlySet<string>): ReadinessFinding {
  if (present.has("Cargo.toml")) {
    return error("rust_unsupported", "Rust apps need a Dockerfile to build, and Console doesn't support Dockerfile builds yet. The build will fail.");
  }

  if (present.has("Dockerfile")) {
    return error("no_buildpack", "Console can't build from a Dockerfile yet, and found nothing else here it knows how to build. The build will fail.");
  }

  if (NODE_DEFAULT_SCRIPTS.some(file => present.has(file))) {
    return error("no_buildpack", "Node.js apps need a package.json to build. The build will fail.");
  }

  if ([...present].some(file => file.endsWith(".html"))) {
    return error(
      "no_buildpack",
      "This looks like a static site. Console only builds apps that run their own web server, such as a package.json with a start script. The build will fail."
    );
  }

  return error("no_buildpack", "Console found no Node.js, Python, Go, Ruby, Java, Scala, PHP or .NET code here, so the build will fail.");
}

function pythonFindingsOf(present: ReadonlySet<string>, procfile: string | undefined): ReadinessFinding[] {
  const findings: ReadinessFinding[] = [];

  if (!PYTHON_DEPENDENCY_FILES.some(file => present.has(file))) {
    findings.push(error("python_no_dependency_file", "Python apps need a requirements.txt, poetry.lock or uv.lock to build. The build will fail."));
  }

  if (lacksProcfileWebLine(present, procfile)) {
    findings.push(
      warning(
        "python_no_procfile",
        present.has("Procfile")
          ? "The Procfile has no web line, so the App won't start. Add one, such as web: gunicorn app:app."
          : "Python apps need a Procfile that says how to start them, such as web: gunicorn app:app. Without one, the App won't start."
      )
    );
  }

  return findings;
}

/** The Node.js buildpack installs dependencies and registers `npm start` only when it finds a lockfile. */
function nodeFindingsOf(present: ReadonlySet<string>, contents: ReadinessInput["contents"]): ReadinessFinding[] {
  const packageJson = parsedPackageJsonOf(contents["package.json"]);
  const hasLockfile = NODE_LOCKFILES.some(file => present.has(file));
  const findings: ReadinessFinding[] = [];

  if (packageJson && !hasLockfile && declaresDependencies(packageJson)) {
    findings.push(
      warning("node_no_lockfile", "Without a package-lock.json, yarn.lock or pnpm-lock.yaml, the build won't install your dependencies. Commit your lockfile.")
    );
  }

  const startFinding = nodeStartFindingOf(present, contents.Procfile, packageJson, hasLockfile);

  return startFinding ? [...findings, startFinding] : findings;
}

/** Without a Procfile the buildpack runs `npm start`, and falls back to `node server.js` or `node index.js`; it has no default for any framework. */
function nodeStartFindingOf(
  present: ReadonlySet<string>,
  procfile: string | undefined,
  packageJson: PackageJson | undefined,
  hasLockfile: boolean
): ReadinessFinding | undefined {
  if (NODE_DEFAULT_SCRIPTS.some(file => present.has(file))) return undefined;

  if (present.has("Procfile")) {
    return lacksProcfileWebLine(present, procfile)
      ? warning("node_no_start", "The Procfile has no web line, so the App won't start. Add one, such as web: npm start.")
      : undefined;
  }

  if (!packageJson) return undefined;

  if (!hasStartScript(packageJson)) {
    return warning("node_no_start", "package.json has no start script, so the App won't start. Add one, or a Procfile with a web line.");
  }

  if (!hasLockfile) {
    return warning(
      "node_no_start",
      "The build only runs your start script when there's a lockfile, so the App won't start. Commit your package-lock.json, yarn.lock or pnpm-lock.yaml."
    );
  }

  return undefined;
}

/** The Procfile buildpack starts the web process by default, or the only process when there is just one. */
function lacksProcfileWebLine(present: ReadonlySet<string>, procfile: string | undefined): boolean {
  if (!present.has("Procfile")) return true;
  if (procfile === undefined) return false;

  const entries = entriesOf(procfile, ":").filter(([key]) => !key.startsWith("#"));

  if (entries.some(([key, command]) => key === "web" && command !== "")) return false;

  const hasEmptyCommand = entries.some(([, command]) => command === "");

  return hasEmptyCommand || new Set(entries.map(([key]) => key)).size !== 1;
}

type PackageJson = { scripts?: unknown; dependencies?: unknown; devDependencies?: unknown };

/** Undefined when package.json could not be read or parsed as an object, which yields no finding. */
function parsedPackageJsonOf(text: string | undefined): PackageJson | undefined {
  if (text === undefined) return undefined;

  try {
    const parsed: unknown = JSON.parse(text);

    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function hasStartScript({ scripts }: PackageJson): boolean {
  return isObject(scripts) && typeof scripts.start === "string";
}

function declaresDependencies({ dependencies, devDependencies }: PackageJson): boolean {
  return [dependencies, devDependencies].some(list => isObject(list) && Object.keys(list).length > 0);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function lfsFindingsOf(gitattributes: string | undefined): ReadinessFinding[] {
  if (gitattributes === undefined || !linesOf(gitattributes).some(tracksLfsFiles)) return [];

  return [warning("lfs_files", "This repository uses Git LFS. Builds don't download LFS files, so your app gets small pointer files instead.")];
}

function tracksLfsFiles(gitattributesLine: string): boolean {
  return !gitattributesLine.trimStart().startsWith("#") && gitattributesLine.split(/\s+/).includes("filter=lfs");
}

function submoduleFindingsOf(gitmodules: string | undefined): ReadinessFinding[] {
  if (gitmodules === undefined) return [];

  const unfetchable = entriesOf(gitmodules, "=").filter(([key, url]) => key === "url" && !FETCHABLE_SUBMODULE_URL.test(url)).length;

  if (unfetchable > 0) {
    return [
      warning("submodules", `Builds only fetch submodules over https, so ${unfetchable === 1 ? "1 submodule" : `${unfetchable} submodules`} won't be fetched.`)
    ];
  }

  return [info("submodules", "Builds also fetch this repository's public submodules. Private submodules can't be fetched yet.")];
}

function linesOf(text: string): string[] {
  return text.split("\n").filter(line => line.length <= MAX_PROBE_LINE_LENGTH);
}

/** Splits each line at its first separator into a lowercase key and a value, both trimmed. */
function entriesOf(text: string, separator: string): [string, string][] {
  return linesOf(text).flatMap(line => {
    const index = line.indexOf(separator);

    return index < 0 ? [] : [[line.slice(0, index).trim().toLowerCase(), line.slice(index + 1).trim()] as [string, string]];
  });
}

function error(code: ReadinessCode, message: string): ReadinessFinding {
  return { code, severity: "error", message };
}

function warning(code: ReadinessCode, message: string): ReadinessFinding {
  return { code, severity: "warning", message };
}

function info(code: ReadinessCode, message: string): ReadinessFinding {
  return { code, severity: "info", message };
}
