import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function mintReportToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");

  return { token, hash: hashReportToken(token) };
}

export function hashReportToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function matchesReportToken(token: string, expectedHash: string | null): boolean {
  if (!expectedHash) return false;

  const actual = Buffer.from(hashReportToken(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
