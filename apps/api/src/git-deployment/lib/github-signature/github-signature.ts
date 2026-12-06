import { createHmac, timingSafeEqual } from "node:crypto";

const SIGNATURE_PREFIX = "sha256=";

export function signGithubPayload(secret: string, payload: string): string {
  return `${SIGNATURE_PREFIX}${createHmac("sha256", secret).update(payload).digest("hex")}`;
}

export function isValidGithubSignature(secret: string, payload: string, signature: string | undefined): boolean {
  if (!signature?.startsWith(SIGNATURE_PREFIX)) return false;

  const actual = Buffer.from(signature);
  const expected = Buffer.from(signGithubPayload(secret, payload));

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
