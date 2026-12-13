import { createSign } from "node:crypto";

const CLOCK_DRIFT_SECONDS = 60;
const LIFETIME_SECONDS = 9 * 60;

function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** GitHub refuses app tokens that live longer than ten minutes, and backdating covers a clock running ahead of GitHub's. */
export function signGithubAppJwt({ appId, privateKey, now }: { appId: string; privateKey: string; now: number }): string {
  const issuedAt = Math.floor(now / 1000) - CLOCK_DRIFT_SECONDS;
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: issuedAt, exp: issuedAt + CLOCK_DRIFT_SECONDS + LIFETIME_SECONDS, iss: appId })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(privateKey.replace(/\\n/g, "\n"), "base64url");

  return `${unsigned}.${signature}`;
}
