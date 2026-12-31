export type RootDirectoryParse = { ok: true; rootDirectory: string | null } | { ok: false; reason: string };

const CONTROL_FORMAT_OR_LONE_SURROGATE = /[\p{Cc}\p{Cf}\p{Cs}]/u;

/** The result names a path inside a checkout, so input that could leave it or read differently to Git, GitHub and a shell is refused rather than repaired. */
export function parseRootDirectory(input: string): RootDirectoryParse {
  const trimmed = input.trim();

  if (CONTROL_FORMAT_OR_LONE_SURROGATE.test(input)) return refuse("The root directory cannot hold control or invalid characters");
  if (trimmed.includes("\\")) return refuse("Separate the folders of the root directory with /, not \\");
  if (trimmed.startsWith("/")) return refuse("Enter the root directory relative to the repository, like apps/web");

  const segments = trimmed.split("/").filter(segment => segment !== "" && segment !== ".");

  if (segments.includes("..")) return refuse("The root directory cannot leave the repository with ..");

  return { ok: true, rootDirectory: segments.length > 0 ? segments.join("/") : null };
}

function refuse(reason: string): RootDirectoryParse {
  return { ok: false, reason };
}
