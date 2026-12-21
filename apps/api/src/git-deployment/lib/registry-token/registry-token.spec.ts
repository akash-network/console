import { describe, expect, it } from "bun:test";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { generateKeyPairSync } from "node:crypto";

import { RegistryTokenSigner } from "./registry-token";

import { createSelfSignedCertificate } from "@test/services/self-signed-certificate";

const NOW = 1_700_000_000_999;
const ACCESS = [{ type: "repository" as const, name: "apps/app-1", actions: ["pull" as const, "push" as const] }];

describe(RegistryTokenSigner.name, () => {
  describe("sign", () => {
    it("returns an ES256 token carrying every configured certificate in x5c, its own first", async () => {
      const { signer, leaf, nextCertificate } = setup({ withNextCertificate: true });

      const { token } = await signer.sign({ subject: "build_1", access: ACCESS, ttlSeconds: 300, now: NOW });

      expect(decodeProtectedHeader(token)).toEqual({
        alg: "ES256",
        typ: "JWT",
        x5c: [leaf.certificateDer.toString("base64"), nextCertificate?.certificateDer.toString("base64")]
      });
    });

    it("returns claims for the registry's service and issuer, with the access granted, living the ttl from now", async () => {
      const { signer, leaf } = setup({});

      const { token } = await signer.sign({ subject: "build_1", access: ACCESS, ttlSeconds: 300, now: NOW });
      const { payload } = await jwtVerify(token, leaf.publicKey, { currentDate: new Date(NOW) });

      expect(payload).toEqual({
        iss: "console-api",
        sub: "build_1",
        aud: "registry.example.com",
        iat: 1_700_000_000,
        nbf: 1_700_000_000,
        exp: 1_700_000_300,
        jti: expect.stringMatching(/^[0-9a-f-]{36}$/),
        access: ACCESS
      });
    });

    it("returns when the token was issued and how long it lives, as the realm answers them", async () => {
      const { signer } = setup({});

      const signed = await signer.sign({ subject: "pull_1", access: [], ttlSeconds: 60, now: NOW });

      expect(signed).toEqual({ token: expect.any(String), expiresIn: 60, issuedAt: new Date("2023-11-14T22:13:20.000Z") });
    });

    it("gives every token its own id", async () => {
      const { signer, leaf } = setup({});

      const tokens = await Promise.all([1, 2].map(() => signer.sign({ subject: "pull_1", access: [], ttlSeconds: 60, now: NOW })));
      const ids = await Promise.all(tokens.map(async ({ token }) => (await jwtVerify(token, leaf.publicKey, { currentDate: new Date(NOW) })).payload.jti));

      expect(new Set(ids).size).toBe(2);
    });
  });

  it("reads a key and certificate whose newlines arrive escaped, as from an environment variable", async () => {
    const { leaf } = setup({});
    const signer = new RegistryTokenSigner({
      privateKey: leaf.privateKeyPem.replace(/\n/g, "\\n"),
      certificate: leaf.certificatePem.replace(/\n/g, "\\n"),
      issuer: "console-api",
      service: "registry.example.com"
    });

    const { token } = await signer.sign({ subject: "pull_1", access: [], ttlSeconds: 60, now: NOW });

    expect(decodeProtectedHeader(token).x5c).toEqual([leaf.certificateDer.toString("base64")]);
  });

  it("refuses a key that is not P-256", () => {
    const { leaf } = setup({});
    const rsaKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    expect(() => new RegistryTokenSigner({ privateKey: rsaKey, certificate: leaf.certificatePem, issuer: "i", service: "s" })).toThrow(
      "The registry token key must be a P-256 key"
    );
  });

  it("refuses a P-384 key", () => {
    const { leaf } = setup({});
    const p384Key = generateKeyPairSync("ec", { namedCurve: "P-384" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    expect(() => new RegistryTokenSigner({ privateKey: p384Key, certificate: leaf.certificatePem, issuer: "i", service: "s" })).toThrow(
      "The registry token key must be a P-256 key"
    );
  });

  it("refuses a certificate of another key", () => {
    const { leaf } = setup({});
    const other = createSelfSignedCertificate();

    expect(() => new RegistryTokenSigner({ privateKey: leaf.privateKeyPem, certificate: other.certificatePem, issuer: "i", service: "s" })).toThrow(
      "The registry token certificate does not belong to the registry token key"
    );
  });

  it("refuses a chain whose first certificate is not the key's own", () => {
    const { leaf } = setup({});
    const other = createSelfSignedCertificate();

    expect(
      () => new RegistryTokenSigner({ privateKey: leaf.privateKeyPem, certificate: `${other.certificatePem}${leaf.certificatePem}`, issuer: "i", service: "s" })
    ).toThrow("The registry token certificate does not belong to the registry token key");
  });

  it("refuses a setting that holds no certificate", () => {
    const { leaf } = setup({});

    expect(() => new RegistryTokenSigner({ privateKey: leaf.privateKeyPem, certificate: "not a certificate", issuer: "i", service: "s" })).toThrow(
      "The registry token certificate does not belong to the registry token key"
    );
  });

  function setup(input: { withNextCertificate?: boolean }) {
    const leaf = createSelfSignedCertificate({ commonName: "console-api" });
    const nextCertificate = input.withNextCertificate ? createSelfSignedCertificate({ commonName: "next" }) : undefined;
    const signer = new RegistryTokenSigner({
      privateKey: leaf.privateKeyPem,
      certificate: `${leaf.certificatePem}${nextCertificate?.certificatePem ?? ""}`,
      issuer: "console-api",
      service: "registry.example.com"
    });

    return { signer, leaf, nextCertificate };
  }
});
