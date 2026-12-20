import { createHmac, timingSafeEqual } from "node:crypto";

export type InstallState = { userId: string; organizationId: string; expiresAt: number };
export type InstallationChoice = InstallState & { installation: { installationId: string; accountLogin: string; accountType: string } };

const INSTALL_STATE_PURPOSE = "github-app-install";
const INSTALLATION_CHOICE_PURPOSE = "github-installation-choice";

/** GitHub hands the state back on the browser's return trip, so it names who started the install and cannot be forged or replayed for another account. */
export function signInstallState(secret: string, state: InstallState): string {
  return signToken(secret, INSTALL_STATE_PURPOSE, state);
}

export function readInstallState(secret: string, signed: string, now: number): InstallState | undefined {
  return readToken<InstallState>(secret, INSTALL_STATE_PURPOSE, signed, now);
}

/** Vouches that GitHub listed the installation for this user, so connecting it later needs no second trip to GitHub. */
export function signInstallationChoice(secret: string, choice: InstallationChoice): string {
  return signToken(secret, INSTALLATION_CHOICE_PURPOSE, choice);
}

export function readInstallationChoice(secret: string, signed: string, now: number): InstallationChoice | undefined {
  return readToken<InstallationChoice>(secret, INSTALLATION_CHOICE_PURPOSE, signed, now);
}

function signToken(secret: string, purpose: string, value: { expiresAt: number }): string {
  const payload = Buffer.from(JSON.stringify(value)).toString("base64url");

  return `${payload}.${sign(secret, purpose, payload).toString("base64url")}`;
}

function readToken<T extends { expiresAt: number }>(secret: string, purpose: string, signed: string, now: number): T | undefined {
  const [payload, signature, ...rest] = signed.split(".");

  if (!payload || !signature || rest.length > 0) return undefined;

  const actual = Buffer.from(signature, "base64url");
  const expected = sign(secret, purpose, payload);

  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return undefined;

  const value = JSON.parse(Buffer.from(payload, "base64url").toString()) as T;

  return value.expiresAt > now ? value : undefined;
}

function sign(secret: string, purpose: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(`${purpose}:${payload}`).digest();
}
