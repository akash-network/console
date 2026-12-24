import { createHash } from "node:crypto";

/** The chain names a token that arrived from elsewhere by the hash of its path, so a path is proven by hashing it. */
export function denomOfPath(path: string): string {
  return path.includes("/") ? `ibc/${createHash("sha256").update(path).digest("hex").toUpperCase()}` : path;
}
