export type AppPreset = { id: string; label: string };

/** The files detection reads, each fetched once and bounded in size by the caller. */
export const PRESET_PROBE_FILES = [
  "package.json",
  "requirements.txt",
  "pyproject.toml",
  "go.mod",
  "Gemfile",
  "pom.xml",
  "build.gradle",
  "Cargo.toml",
  "composer.json",
  "Dockerfile"
] as const;

export type PresetProbeFile = (typeof PRESET_PROBE_FILES)[number];

/** The probe files whose content tells frameworks apart; the rest only matter by being there. */
export const PRESET_MANIFEST_FILES: readonly PresetProbeFile[] = ["package.json", "requirements.txt", "pyproject.toml"];

type RepositoryFiles = Partial<Record<PresetProbeFile, string>>;

const JAVASCRIPT_FRAMEWORKS: ReadonlyArray<{ dependency: string; preset: AppPreset }> = [
  { dependency: "next", preset: { id: "nextjs", label: "Next.js" } },
  { dependency: "nuxt", preset: { id: "nuxt", label: "Nuxt" } },
  { dependency: "@sveltejs/kit", preset: { id: "sveltekit", label: "SvelteKit" } },
  { dependency: "@remix-run/node", preset: { id: "remix", label: "Remix" } },
  { dependency: "astro", preset: { id: "astro", label: "Astro" } },
  { dependency: "@angular/core", preset: { id: "angular", label: "Angular" } },
  { dependency: "gatsby", preset: { id: "gatsby", label: "Gatsby" } },
  { dependency: "@docusaurus/core", preset: { id: "docusaurus", label: "Docusaurus" } },
  { dependency: "vite", preset: { id: "vite", label: "Vite" } }
];

const PYTHON_FRAMEWORKS: ReadonlyArray<{ dependency: string; preset: AppPreset }> = [
  { dependency: "django", preset: { id: "django", label: "Django" } },
  { dependency: "fastapi", preset: { id: "fastapi", label: "FastAPI" } },
  { dependency: "flask", preset: { id: "flask", label: "Flask" } },
  { dependency: "streamlit", preset: { id: "streamlit", label: "Streamlit" } },
  { dependency: "gradio", preset: { id: "gradio", label: "Gradio" } }
];

const LANGUAGE_MARKERS: ReadonlyArray<{ file: PresetProbeFile; preset: AppPreset }> = [
  { file: "go.mod", preset: { id: "go", label: "Go" } },
  { file: "Gemfile", preset: { id: "ruby", label: "Ruby" } },
  { file: "pom.xml", preset: { id: "java", label: "Java (Maven)" } },
  { file: "build.gradle", preset: { id: "java", label: "Java (Gradle)" } },
  { file: "Cargo.toml", preset: { id: "rust", label: "Rust" } },
  { file: "composer.json", preset: { id: "php", label: "PHP" } }
];

export const GENERIC_PRESET: AppPreset = { id: "buildpacks", label: "Other (detected at build time)" };

/** Repository content is untrusted, so a file that cannot be read as expected means "not detected", never an error. */
export function detectPreset(files: RepositoryFiles): AppPreset {
  return (
    javascriptPresetOf(files["package.json"]) ??
    pythonPresetOf(files) ??
    LANGUAGE_MARKERS.find(({ file }) => files[file] !== undefined)?.preset ??
    GENERIC_PRESET
  );
}

function javascriptPresetOf(packageJson: string | undefined): AppPreset | undefined {
  if (packageJson === undefined) return undefined;

  const dependencies = dependenciesOf(packageJson);

  return JAVASCRIPT_FRAMEWORKS.find(({ dependency }) => dependencies.has(dependency))?.preset ?? { id: "node", label: "Node.js" };
}

function dependenciesOf(packageJson: string): Set<string> {
  try {
    const parsed = JSON.parse(packageJson) as { dependencies?: unknown; devDependencies?: unknown };

    return new Set([...namesOf(parsed.dependencies), ...namesOf(parsed.devDependencies)]);
  } catch {
    return new Set();
  }
}

function namesOf(dependencies: unknown): string[] {
  return Object.keys(dependencies ?? {});
}

function pythonPresetOf(files: RepositoryFiles): AppPreset | undefined {
  const manifests = [files["requirements.txt"], files["pyproject.toml"]].filter(manifest => manifest !== undefined);

  if (manifests.length === 0) return undefined;

  const text = manifests.join("\n").toLowerCase();

  return (
    PYTHON_FRAMEWORKS.find(({ dependency }) => new RegExp(`(^|[^a-z0-9_-])${dependency}([^a-z0-9_-]|$)`).test(text))?.preset ?? {
      id: "python",
      label: "Python"
    }
  );
}
