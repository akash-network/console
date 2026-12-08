import { createHmac, timingSafeEqual } from "node:crypto";

export type InstallState = { userId: string; organizationId: string; expiresAt: number };

const STATE_PURPOSE = "github-app-install";

/** GitHub hands the state back on the browser's return trip, so it names who started the install and cannot be forged or replayed for another account. */
export function signInstallState(secret: string, state: InstallState): string {
  const payload = Buffer.from(JSON.stringify(state)).toString("base64url");

  return `${payload}.${sign(secret, payload).toString("base64url")}`;
}

export function readInstallState(secret: string, signed: string, now: number): InstallState | undefined {
  const [payload, signature, ...rest] = signed.split(".");

  if (!payload || !signature || rest.length > 0) return undefined;

  const actual = Buffer.from(signature, "base64url");
  const expected = sign(secret, payload);

  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return undefined;

  const state = JSON.parse(Buffer.from(payload, "base64url").toString()) as InstallState;

  return state.expiresAt > now ? state : undefined;
}

function sign(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(`${STATE_PURPOSE}:${payload}`).digest();
}
