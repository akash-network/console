import { describe, expect, it } from "bun:test";

import { assessReadiness, type ReadinessInput } from "./assess-readiness";

const PACKAGE_WITH_START = JSON.stringify({ scripts: { start: "node app.js" } });
const PACKAGE_WITHOUT_START = JSON.stringify({ scripts: { build: "vite build" } });

describe(assessReadiness.name, () => {
  describe("when no buildpack of the builder detects the code", () => {
    it("explains that Rust is not supported for a Cargo.toml", () => {
      expect(assessReadiness(input({ files: ["Cargo.toml", "Dockerfile", "src"] }))).toEqual([
        {
          code: "rust_unsupported",
          severity: "error",
          message: "Rust apps need a Dockerfile to build, and Console doesn't support Dockerfile builds yet. The build will fail."
        }
      ]);
    });

    it("explains that Dockerfile builds are not supported for a Dockerfile", () => {
      expect(assessReadiness(input({ files: ["Dockerfile", "server.ts", "README.md"] }))).toEqual([
        {
          code: "no_buildpack",
          severity: "error",
          message: "Console can't build from a Dockerfile yet, and found nothing else here it knows how to build. The build will fail."
        }
      ]);
    });

    it("asks for a Gemfile.lock for a Gemfile without one", () => {
      expect(assessReadiness(input({ files: ["Gemfile", "config.ru"] }))).toEqual([
        {
          code: "no_buildpack",
          severity: "error",
          message: "Ruby apps need a Gemfile.lock to build. Run bundle install and commit the lockfile, or the build will fail."
        }
      ]);
    });

    it("explains that a static site needs a web server", () => {
      expect(assessReadiness(input({ files: ["index.html", "styles.css", "README.md"] }))).toEqual([
        {
          code: "no_buildpack",
          severity: "error",
          message:
            "This looks like a static site. Console only builds apps that run their own web server, such as a package.json with a start script. The build will fail."
        }
      ]);
    });

    it("names the supported languages when nothing is recognised", () => {
      expect(assessReadiness(input({ files: ["README.md", "main.c"] }))).toEqual([
        {
          code: "no_buildpack",
          severity: "error",
          message: "Console found no Node.js, Python, Go, Ruby, Java, Scala, PHP or .NET code here, so the build will fail."
        }
      ]);
    });
  });

  describe("when a buildpack other than Node.js or Python builds the code", () => {
    it.each([
      ["Ruby", ["Gemfile", "Gemfile.lock"]],
      ["Ruby from its Gemfile.lock alone, ahead of Node.js", ["Gemfile.lock", "server.js"]],
      ["Maven", ["pom.xml"]],
      ["Maven with a YAML POM", ["pom.yml"]],
      ["Gradle", ["settings.gradle.kts"]],
      ["Scala", ["build.sbt"]],
      ["Go", ["go.mod", "Dockerfile"]],
      ["PHP", ["composer.json", "index.html"]],
      [".NET", ["Api.csproj"]],
      [".NET with a single C# file", ["Program.cs"]]
    ])("finds nothing for %s", (_, files) => {
      expect(assessReadiness(input({ files }))).toEqual([]);
    });

    it("fails the build of a Gemfile without a Gemfile.lock even beside a package.json, since Ruby comes first", () => {
      expect(assessReadiness(input({ files: ["Gemfile", "package.json", "package-lock.json"], contents: { "package.json": PACKAGE_WITH_START } }))).toEqual([
        {
          code: "no_buildpack",
          severity: "error",
          message: "Ruby apps need a Gemfile.lock to build. Run bundle install and commit the lockfile, or the build will fail."
        }
      ]);
    });

    it("lets a language the builder supports win over Cargo.toml", () => {
      expect(assessReadiness(input({ files: ["Cargo.toml", "go.mod"] }))).toEqual([]);
    });
  });

  describe("when the Python buildpack builds the code", () => {
    it.each(["requirements.txt", "poetry.lock", "uv.lock"])("finds nothing for %s with a Procfile web line", dependencyFile => {
      expect(assessReadiness(input({ files: [dependencyFile, "Procfile"], contents: { Procfile: "web: gunicorn app:app\n" } }))).toEqual([]);
    });

    it("warns that a Python app without a Procfile won't start", () => {
      expect(assessReadiness(input({ files: ["requirements.txt", "app.py"] }))).toEqual([
        {
          code: "python_no_procfile",
          severity: "warning",
          message: "Python apps need a Procfile that says how to start them, such as web: gunicorn app:app. Without one, the App won't start."
        }
      ]);
    });

    it("warns that a Procfile of several processes without a web line won't start the App", () => {
      const procfile = "worker: celery -A tasks worker\nbeat: celery -A tasks beat\n";

      expect(assessReadiness(input({ files: ["requirements.txt", "Procfile"], contents: { Procfile: procfile } }))).toEqual([
        {
          code: "python_no_procfile",
          severity: "warning",
          message: "The Procfile has no web line, so the App won't start. Add one, such as web: gunicorn app:app."
        }
      ]);
    });

    it("finds nothing for a Procfile whose only process is not named web, since the buildpack starts it by default", () => {
      expect(assessReadiness(input({ files: ["requirements.txt", "Procfile"], contents: { Procfile: "app: gunicorn app:app\n" } }))).toEqual([]);
    });

    it("finds nothing for a Procfile that lists its only process type twice", () => {
      const procfile = "app: gunicorn app:app\napp: gunicorn main:app\n";

      expect(assessReadiness(input({ files: ["requirements.txt", "Procfile"], contents: { Procfile: procfile } }))).toEqual([]);
    });

    it.each([
      ["with Windows line endings", "release: migrate\r\nweb: gunicorn app:app\r\n"],
      ["indented and in capitals", "  WEB: gunicorn app:app"],
      ["with a space before the colon", "web : gunicorn app:app"]
    ])("reads a web line %s", (_, procfile) => {
      expect(assessReadiness(input({ files: ["requirements.txt", "Procfile"], contents: { Procfile: procfile } }))).toEqual([]);
    });

    it.each([
      ["an empty command", "web:   \n"],
      ["an empty command beside another process", "web:\nworker: celery -A tasks worker\n"],
      ["a longer process name", "webhooks: python hooks.py\nworker: celery -A tasks worker\n"],
      ["a commented web line", "# web: gunicorn app:app\n"]
    ])("does not take a web line with %s for one", (_, procfile) => {
      expect(assessReadiness(input({ files: ["requirements.txt", "Procfile"], contents: { Procfile: procfile } })).map(({ code }) => code)).toEqual([
        "python_no_procfile"
      ]);
    });

    it("finds nothing about a Procfile it could not read", () => {
      expect(assessReadiness(input({ files: ["requirements.txt", "Procfile"] }))).toEqual([]);
    });

    it("fails the build of a Python app without a dependency file Heroku installs from", () => {
      expect(assessReadiness(input({ files: ["pyproject.toml", "Procfile"], contents: { Procfile: "web: uvicorn main:app" } }))).toEqual([
        {
          code: "python_no_dependency_file",
          severity: "error",
          message: "Python apps need a requirements.txt, poetry.lock or uv.lock to build. The build will fail."
        }
      ]);
    });

    it.each(["requirements", "Requirements.txt", "requirments.txt"])("builds as Python a repository with a misspelled %s", misspelled => {
      expect(
        assessReadiness(
          input({ files: ["package.json", "package-lock.json", misspelled, "Procfile"], contents: { "package.json": PACKAGE_WITH_START, Procfile: "web: x" } })
        )
      ).toEqual([
        {
          code: "python_no_dependency_file",
          severity: "error",
          message: "Python apps need a requirements.txt, poetry.lock or uv.lock to build. The build will fail."
        }
      ]);
    });

    it("builds as Python a repository that also has a package.json, since Python comes first", () => {
      expect(
        assessReadiness(input({ files: ["package.json", "main.py"], contents: { "package.json": PACKAGE_WITHOUT_START } })).map(({ code }) => code)
      ).toEqual(["python_no_dependency_file", "python_no_procfile"]);
    });
  });

  describe("when the Node.js buildpack builds the code", () => {
    it.each(["package-lock.json", "yarn.lock", "pnpm-lock.yaml"])("finds nothing for a start script and %s", lockfile => {
      expect(assessReadiness(input({ files: ["package.json", lockfile], contents: { "package.json": PACKAGE_WITH_START } }))).toEqual([]);
    });

    it("warns that a package.json without a start script won't start", () => {
      expect(
        assessReadiness(input({ files: ["package.json", "package-lock.json", "index.html"], contents: { "package.json": PACKAGE_WITHOUT_START } }))
      ).toEqual([
        {
          code: "node_no_start",
          severity: "warning",
          message: "package.json has no start script, so the App won't start. Add one, or a Procfile with a web line."
        }
      ]);
    });

    it.each([
      ["scripts is not an object", JSON.stringify({ scripts: "start" })],
      ["start is not a string", JSON.stringify({ scripts: { start: 1 } })],
      ["scripts is a list", JSON.stringify({ scripts: ["start"] })]
    ])("warns about the start script when %s", (_, packageJson) => {
      expect(assessReadiness(input({ files: ["package.json", "yarn.lock"], contents: { "package.json": packageJson } })).map(({ code }) => code)).toEqual([
        "node_no_start"
      ]);
    });

    it.each(["server.js", "index.js"])("finds no start problem when the buildpack can run %s", script => {
      expect(assessReadiness(input({ files: ["package.json", "package-lock.json", script], contents: { "package.json": PACKAGE_WITHOUT_START } }))).toEqual([]);
    });

    it("finds no start problem for a Procfile web line", () => {
      expect(
        assessReadiness(
          input({
            files: ["package.json", "package-lock.json", "Procfile"],
            contents: { "package.json": PACKAGE_WITHOUT_START, Procfile: "web: npm run serve" }
          })
        )
      ).toEqual([]);
    });

    it("finds no start problem for a Procfile whose only process the buildpack starts by default", () => {
      expect(
        assessReadiness(
          input({
            files: ["package.json", "package-lock.json", "Procfile"],
            contents: { "package.json": PACKAGE_WITHOUT_START, Procfile: "app: node app.js" }
          })
        )
      ).toEqual([]);
    });

    it("warns about a Procfile without a web line, which keeps the buildpack from running npm start", () => {
      expect(
        assessReadiness(
          input({
            files: ["package.json", "package-lock.json", "Procfile"],
            contents: { "package.json": PACKAGE_WITH_START, Procfile: "worker: node worker.js\nclock: node clock.js" }
          })
        )
      ).toEqual([
        {
          code: "node_no_start",
          severity: "warning",
          message: "The Procfile has no web line, so the App won't start. Add one, such as web: npm start."
        }
      ]);
    });

    it.each([
      ["could not be read", undefined],
      ["is not JSON", "{ not json"],
      ["holds null", "null"],
      ["holds a list", "[]"]
    ])("finds no start problem when package.json %s", (_, packageJson) => {
      expect(assessReadiness(input({ files: ["package.json", "package-lock.json"], contents: { "package.json": packageJson } }))).toEqual([]);
    });

    it("warns that the build won't install the dependencies of a package.json without a lockfile", () => {
      const packageJson = JSON.stringify({ scripts: { start: "node server.js" }, dependencies: { express: "5.0.0" } });

      expect(assessReadiness(input({ files: ["package.json", "server.js"], contents: { "package.json": packageJson } }))).toEqual([
        {
          code: "node_no_lockfile",
          severity: "warning",
          message: "Without a package-lock.json, yarn.lock or pnpm-lock.yaml, the build won't install your dependencies. Commit your lockfile."
        }
      ]);
    });

    it("warns about missing dev dependencies too", () => {
      const packageJson = JSON.stringify({ dependencies: {}, devDependencies: { vite: "8.0.0" } });

      expect(assessReadiness(input({ files: ["package.json", "index.js"], contents: { "package.json": packageJson } })).map(({ code }) => code)).toEqual([
        "node_no_lockfile"
      ]);
    });

    it.each([
      ["no dependencies", JSON.stringify({ scripts: { start: "node server.js" } })],
      ["empty dependencies", JSON.stringify({ dependencies: {}, devDependencies: {} })],
      ["dependencies that are not an object", JSON.stringify({ dependencies: ["express"] })]
    ])("finds no lockfile problem for a package.json with %s", (_, packageJson) => {
      expect(assessReadiness(input({ files: ["package.json", "server.js"], contents: { "package.json": packageJson } }))).toEqual([]);
    });

    it("warns that the start script won't run without a lockfile", () => {
      expect(assessReadiness(input({ files: ["package.json"], contents: { "package.json": PACKAGE_WITH_START } }))).toEqual([
        {
          code: "node_no_start",
          severity: "warning",
          message:
            "The build only runs your start script when there's a lockfile, so the App won't start. Commit your package-lock.json, yarn.lock or pnpm-lock.yaml."
        }
      ]);
    });

    it("warns about both the dependencies and the start script of an app without a lockfile", () => {
      const packageJson = JSON.stringify({ scripts: { start: "next start" }, dependencies: { next: "16.0.0" } });

      expect(assessReadiness(input({ files: ["package.json"], contents: { "package.json": packageJson } })).map(({ code }) => code)).toEqual([
        "node_no_lockfile",
        "node_no_start"
      ]);
    });

    it.each(["server.js", "index.js"])("fails the build of a %s without a package.json", script => {
      expect(assessReadiness(input({ files: [script] }))).toEqual([
        { code: "no_buildpack", severity: "error", message: "Node.js apps need a package.json to build. The build will fail." }
      ]);
    });

    it("explains that Dockerfile builds are not supported for a server.js next to a Dockerfile", () => {
      expect(assessReadiness(input({ files: ["server.js", "Dockerfile"] }))[0].message).toBe(
        "Console can't build from a Dockerfile yet, and found nothing else here it knows how to build. The build will fail."
      );
    });
  });

  describe("when the repository uses Git LFS", () => {
    it("warns that LFS files arrive as pointers", () => {
      expect(assessReadiness(input({ files: ["go.mod"], contents: { ".gitattributes": "*.psd filter=lfs diff=lfs merge=lfs -text\n" } }))).toEqual([
        {
          code: "lfs_files",
          severity: "warning",
          message: "This repository uses Git LFS. Builds don't download LFS files, so your app gets small pointer files instead."
        }
      ]);
    });

    it("finds nothing for attributes without the LFS filter", () => {
      expect(assessReadiness(input({ files: ["go.mod"], contents: { ".gitattributes": "* text=auto eol=lf\n*.lfsdata binary\n" } }))).toEqual([]);
    });

    it.each([
      ["at the start of the line", "# *.psd filter=lfs diff=lfs merge=lfs -text\n"],
      ["after indentation", "  #*.psd filter=lfs\n"]
    ])("finds nothing for an LFS rule commented out %s", (_, gitattributes) => {
      expect(assessReadiness(input({ files: ["go.mod"], contents: { ".gitattributes": gitattributes } }))).toEqual([]);
    });
  });

  describe("when the repository has submodules", () => {
    it("notes that public submodules with an https or relative address are fetched", () => {
      const gitmodules = [
        '[submodule "ui"]',
        "\tpath = ui",
        "\turl = https://github.com/acme/ui.git",
        '[submodule "shared"]',
        "\tpath = shared",
        "\turl = ../shared.git",
        '[submodule "docs"]',
        "\tpath = docs",
        "\turl=./docs.git"
      ].join("\n");

      expect(assessReadiness(input({ files: ["go.mod"], contents: { ".gitmodules": gitmodules } }))).toEqual([
        {
          code: "submodules",
          severity: "info",
          message: "Builds also fetch this repository's public submodules. Private submodules can't be fetched yet."
        }
      ]);
    });

    it.each([
      ["fetches", '"https://github.com/acme/ui.git"', "info"],
      ["warns about", '"git@github.com:acme/ui.git"', "warning"]
    ])("%s a submodule whose quoted address is %s", (_, url, severity) => {
      const gitmodules = `[submodule "ui"]\n\tpath = ui\n\turl = ${url}\n`;

      expect(assessReadiness(input({ files: ["go.mod"], contents: { ".gitmodules": gitmodules } })).map(finding => finding.severity)).toEqual([severity]);
    });

    it("notes the submodules of a .gitmodules it could not read", () => {
      expect(assessReadiness(input({ files: ["go.mod"], contents: { ".gitmodules": "" } })).map(({ severity }) => severity)).toEqual(["info"]);
    });

    it.each([
      ["an SSH address", "git@github.com:acme/ui.git", "1 submodule"],
      ["an ssh:// address", "ssh://git@github.com/acme/ui.git", "1 submodule"],
      ["a local path", "/srv/git/ui.git", "1 submodule"],
      ["a file:// address", "file:///srv/git/ui.git", "1 submodule"],
      ["an http:// address", "http://example.com/ui.git", "1 submodule"]
    ])("warns about a submodule with %s", (_, url, count) => {
      const gitmodules = `[submodule "ui"]\n\tpath = ui\n\turl = ${url}\n[submodule "lib"]\n\tpath = lib\n\turl = https://github.com/acme/lib.git\n`;

      expect(assessReadiness(input({ files: ["go.mod"], contents: { ".gitmodules": gitmodules } }))).toEqual([
        {
          code: "submodules",
          severity: "warning",
          message: `Builds only fetch submodules over https, so ${count} won't be fetched.`
        }
      ]);
    });

    it("counts every submodule it won't fetch", () => {
      const gitmodules = '[submodule "a"]\n\turl = git@github.com:acme/a.git\n[submodule "b"]\n\turl = /srv/b\n';

      expect(assessReadiness(input({ files: ["go.mod"], contents: { ".gitmodules": gitmodules } }))[0].message).toBe(
        "Builds only fetch submodules over https, so 2 submodules won't be fetched."
      );
    });
  });

  describe("when a probe file holds lines built to stall a backtracking parser", () => {
    const PATHOLOGICAL_LENGTH = 256 * 1024;

    it.each([
      [".gitmodules", `url = x${" \t".repeat(PATHOLOGICAL_LENGTH / 2)}y`],
      ["Procfile", `web${" ".repeat(PATHOLOGICAL_LENGTH)}x`],
      [".gitattributes", `filter${" ".repeat(PATHOLOGICAL_LENGTH)}= lfs`]
    ] as const)("reads a 256 KB line of %s in linear time", (file, line) => {
      const startedAt = performance.now();

      assessReadiness(input({ files: ["requirements.txt", "Procfile"], contents: { [file]: `${line}\n`.repeat(4) } }));

      expect(performance.now() - startedAt).toBeLessThan(500);
    });

    it.each([
      [2048, "warning"],
      [2049, "info"]
    ])("reads a .gitmodules line of %i characters as a %s", (length, severity) => {
      const line = "url = git@github.com:acme/".padEnd(length, "a");

      expect(assessReadiness(input({ files: ["go.mod"], contents: { ".gitmodules": `${line}\n` } }))[0].severity).toBe(severity);
    });

    it("ignores lines of a .gitmodules that are not url entries", () => {
      expect(
        assessReadiness(
          input({
            files: ["go.mod"],
            contents: { ".gitmodules": '[submodule "a"]\n\tpath = git@github.com:acme/a.git\n\turl = https://github.com/acme/a.git\n' }
          })
        )[0].severity
      ).toBe("info");
    });
  });

  it("lists build findings before LFS and submodule findings", () => {
    expect(
      assessReadiness(input({ files: ["index.html"], contents: { ".gitattributes": "*.bin filter=lfs", ".gitmodules": "" } })).map(({ code }) => code)
    ).toEqual(["no_buildpack", "lfs_files", "submodules"]);
  });

  function input({ files, contents = {} }: Partial<ReadinessInput>): ReadinessInput {
    return { files: files ?? [], contents };
  }
});
