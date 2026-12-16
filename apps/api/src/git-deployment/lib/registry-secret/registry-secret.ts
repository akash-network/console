import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function mintRegistrySecret(): { secret: string; hash: string } {
  const secret = randomBytes(32).toString("base64url");

  return { secret, hash: hashRegistrySecret(secret) };
}

export function hashRegistrySecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** Compares digests of equal length, so how long the comparison takes says nothing about the secret. */
export function matchesRegistrySecret(secret: string, expectedHash: string | null): boolean {
  if (!expectedHash) return false;

  const actual = Buffer.from(hashRegistrySecret(secret), "hex");
  const expected = Buffer.from(expectedHash, "hex");

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function buildRegistryUsernameOf(buildId: string): string {
  return `build_${buildId}`;
}

export function pullRegistryUsernameOf(credentialId: string): string {
  return `pull_${credentialId}`;
}
