import { describe, expect, it } from "bun:test";

import { detectPreset, GENERIC_PRESET } from "./detect-preset";

describe(detectPreset.name, () => {
  describe("when the repository has a package.json", () => {
    it.each([
      ["next", { id: "nextjs", label: "Next.js" }],
      ["nuxt", { id: "nuxt", label: "Nuxt" }],
      ["@sveltejs/kit", { id: "sveltekit", label: "SvelteKit" }],
      ["@remix-run/node", { id: "remix", label: "Remix" }],
      ["astro", { id: "astro", label: "Astro" }],
      ["@angular/core", { id: "angular", label: "Angular" }],
      ["gatsby", { id: "gatsby", label: "Gatsby" }],
      ["@docusaurus/core", { id: "docusaurus", label: "Docusaurus" }],
      ["vite", { id: "vite", label: "Vite" }]
    ])("returns the framework preset for a dependency on %s", (dependency, preset) => {
      expect(detectPreset({ "package.json": JSON.stringify({ dependencies: { [dependency]: "1.0.0" } }) })).toEqual(preset);
    });

    it("returns the framework preset for a dev dependency", () => {
      expect(detectPreset({ "package.json": JSON.stringify({ devDependencies: { vite: "5.0.0" } }) })).toEqual({ id: "vite", label: "Vite" });
    });

    it("returns the framework preset for a dev dependency when dependencies is null", () => {
      expect(detectPreset({ "package.json": JSON.stringify({ dependencies: null, devDependencies: { next: "14.0.0" } }) })).toEqual({
        id: "nextjs",
        label: "Next.js"
      });
    });

    it("returns the first framework in order when several are present", () => {
      expect(detectPreset({ "package.json": JSON.stringify({ dependencies: { vite: "5.0.0", next: "14.0.0" } }) })).toEqual({ id: "nextjs", label: "Next.js" });
    });

    it("returns the Node.js preset for no known framework", () => {
      expect(detectPreset({ "package.json": JSON.stringify({ dependencies: { express: "4.0.0" } }) })).toEqual({ id: "node", label: "Node.js" });
    });

    it("returns the Node.js preset when dependencies is not an object", () => {
      expect(detectPreset({ "package.json": JSON.stringify({ dependencies: "next" }) })).toEqual({ id: "node", label: "Node.js" });
    });

    it("returns the Node.js preset for a package.json that is not JSON", () => {
      expect(detectPreset({ "package.json": "{ not json" })).toEqual({ id: "node", label: "Node.js" });
    });

    it("returns the Node.js preset for an empty package.json", () => {
      expect(detectPreset({ "package.json": "" })).toEqual({ id: "node", label: "Node.js" });
    });

    it("prefers JavaScript over Python and language markers", () => {
      expect(detectPreset({ "package.json": "{}", "requirements.txt": "django", "go.mod": "module x" })).toEqual({ id: "node", label: "Node.js" });
    });
  });

  describe("when the repository has a Python manifest", () => {
    it.each([
      ["django", { id: "django", label: "Django" }],
      ["fastapi", { id: "fastapi", label: "FastAPI" }],
      ["flask", { id: "flask", label: "Flask" }],
      ["streamlit", { id: "streamlit", label: "Streamlit" }],
      ["gradio", { id: "gradio", label: "Gradio" }]
    ])("returns the framework preset for a requirement on %s", (dependency, preset) => {
      expect(detectPreset({ "requirements.txt": `requests==2.31.0\n${dependency}==1.0.0\n` })).toEqual(preset);
    });

    it("reads framework names case-insensitively", () => {
      expect(detectPreset({ "requirements.txt": "Django>=4.2" })).toEqual({ id: "django", label: "Django" });
    });

    it("returns the framework preset from pyproject.toml", () => {
      expect(detectPreset({ "pyproject.toml": '[project]\ndependencies = ["fastapi>=0.110"]' })).toEqual({ id: "fastapi", label: "FastAPI" });
    });

    it("reads a framework that starts the second manifest", () => {
      expect(detectPreset({ "requirements.txt": "requests", "pyproject.toml": "flask = '3'" })).toEqual({ id: "flask", label: "Flask" });
    });

    it("returns the first framework in order when several are present", () => {
      expect(detectPreset({ "requirements.txt": "gradio\ndjango" })).toEqual({ id: "django", label: "Django" });
    });

    it("reads a framework on its own line in a file with Windows line endings", () => {
      expect(detectPreset({ "requirements.txt": "requests\r\nstreamlit\r\n" })).toEqual({ id: "streamlit", label: "Streamlit" });
    });

    it.each([
      ["a longer package name", "django-environ==0.11"],
      ["a package with an underscore suffix", "flask_cors"],
      ["a package with a prefix", "pyfastapi"],
      ["a package with a digit suffix", "streamlit2"]
    ])("returns the Python preset for %s that contains a framework name", (_, requirement) => {
      expect(detectPreset({ "requirements.txt": requirement })).toEqual({ id: "python", label: "Python" });
    });

    it("returns the Python preset for an empty requirements.txt", () => {
      expect(detectPreset({ "requirements.txt": "" })).toEqual({ id: "python", label: "Python" });
    });

    it("prefers Python over language markers", () => {
      expect(detectPreset({ "pyproject.toml": "", "go.mod": "module x" })).toEqual({ id: "python", label: "Python" });
    });
  });

  describe("when the repository has only a language marker", () => {
    it.each([
      ["go.mod", { id: "go", label: "Go" }],
      ["Gemfile", { id: "ruby", label: "Ruby" }],
      ["pom.xml", { id: "java", label: "Java (Maven)" }],
      ["build.gradle", { id: "java", label: "Java (Gradle)" }],
      ["Cargo.toml", { id: "rust", label: "Rust (not supported yet)" }],
      ["composer.json", { id: "php", label: "PHP" }]
    ] as const)("returns the language preset for %s", (file, preset) => {
      expect(detectPreset({ [file]: "" })).toEqual(preset);
    });
  });

  it("returns the generic preset for a Dockerfile alone", () => {
    expect(detectPreset({ Dockerfile: "FROM node:22" })).toEqual(GENERIC_PRESET);
  });

  it("returns the generic buildpacks preset when nothing is detected", () => {
    expect(detectPreset({})).toEqual({ id: "buildpacks", label: "Other (detected at build time)" });
  });
});
