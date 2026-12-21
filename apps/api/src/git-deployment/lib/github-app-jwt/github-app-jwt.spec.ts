import { describe, expect, it } from "bun:test";
import { createVerify, generateKeyPairSync } from "node:crypto";

import { signGithubAppJwt } from "./github-app-jwt";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" }
});

describe(signGithubAppJwt.name, () => {
  it("returns an RS256 JWT header", () => {
    const [header] = signGithubAppJwt({ appId: "12345", privateKey, now: 1_700_000_000_999 }).split(".");

    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
  });

  it("returns claims issued by the app, backdated a minute and expiring nine minutes from now", () => {
    const [, claims] = signGithubAppJwt({ appId: "12345", privateKey, now: 1_700_000_000_999 }).split(".");

    expect(decode(claims)).toEqual({ iat: 1_699_999_940, exp: 1_700_000_540, iss: "12345" });
  });

  it("returns a token whose signature verifies with the app's public key", () => {
    const [header, claims, signature] = signGithubAppJwt({ appId: "12345", privateKey, now: 1_700_000_000_000 }).split(".");

    expect(verify(`${header}.${claims}`, signature)).toBe(true);
  });

  it("signs with a private key whose newlines arrive escaped, as from an environment variable", () => {
    const [header, claims, signature] = signGithubAppJwt({ appId: "12345", privateKey: privateKey.replace(/\n/g, "\\n"), now: 1_700_000_000_000 }).split(".");

    expect(verify(`${header}.${claims}`, signature)).toBe(true);
  });

  function decode(part: string) {
    return JSON.parse(Buffer.from(part, "base64url").toString());
  }

  function verify(unsigned: string, signature: string) {
    return createVerify("RSA-SHA256").update(unsigned).verify(publicKey, Buffer.from(signature, "base64url"));
  }
});
