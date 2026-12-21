import { describe, expect, it, onTestFinished, vi } from "bun:test";
import { decodeProtectedHeader, jwtVerify } from "jose";

import { envSchema } from "@src/git-deployment/config/env.config";
import { RegistryTokenService } from "./registry-token.service";

import { createSelfSignedCertificate } from "@test/services/self-signed-certificate";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const NOT_CONFIGURED = {
  status: 503,
  message: "The image registry of this Console environment does not use token auth",
  errorCode: "registry_token_auth_not_configured"
};
const ACCESS = [{ type: "repository" as const, name: "apps/app-1", actions: ["pull" as const] }];

describe(RegistryTokenService.name, () => {
  describe("isConfigured", () => {
    it("is true once the key, certificate, service and issuer are all set", () => {
      const { service } = setup({});

      expect(service.isConfigured).toBe(true);
    });

    it.each(["privateKey", "certificate", "service", "issuer"] as const)("is false without the %s", missing => {
      const { service } = setup({ [missing]: "" });

      expect(service.isConfigured).toBe(false);
    });
  });

  describe("sign", () => {
    it("signs a token for the registry's service and issuer, living the configured ttl", async () => {
      const { service, signing } = setup({ ttlSeconds: "120" });

      const signed = await service.sign({ subject: "build_1", access: ACCESS });
      const { payload } = await jwtVerify(signed.token, signing.publicKey, { currentDate: NOW });

      expect(signed).toMatchObject({ expiresIn: 120, issuedAt: NOW });
      expect(payload).toMatchObject({ iss: "console-api", aud: "registry.example.com", sub: "build_1", exp: NOW.getTime() / 1000 + 120, access: ACCESS });
      expect(decodeProtectedHeader(signed.token).x5c).toEqual([signing.certificateDer.toString("base64")]);
    });

    it("signs a token living the ttl asked for", async () => {
      const { service } = setup({});

      expect(await service.sign({ subject: "build_1", access: ACCESS, ttlSeconds: 30 })).toMatchObject({ expiresIn: 30 });
    });

    it("ends the token at the moment it may live no later than, when that comes before its ttl runs out", async () => {
      const { service, signing } = setup({ ttlSeconds: "300" });

      const signed = await service.sign({ subject: "build_1", access: ACCESS, notAfter: new Date(NOW.getTime() + 90_999) });
      const { payload } = await jwtVerify(signed.token, signing.publicKey, { currentDate: NOW });

      expect(signed).toMatchObject({ expiresIn: 90, issuedAt: NOW });
      expect(payload.exp).toBe(NOW.getTime() / 1000 + 90);
    });

    it("keeps the ttl when the moment the token may live no later than comes after it", async () => {
      const { service } = setup({ ttlSeconds: "300" });

      expect(await service.sign({ subject: "build_1", access: ACCESS, notAfter: new Date(NOW.getTime() + 301_000) })).toMatchObject({ expiresIn: 300 });
    });

    it("signs an already expired token when the moment it may live no later than has passed", async () => {
      const { service } = setup({ ttlSeconds: "300" });

      expect(await service.sign({ subject: "build_1", access: ACCESS, notAfter: new Date(NOW.getTime() - 5_000) })).toMatchObject({ expiresIn: 0 });
    });

    it("throws a 503 when token auth is not configured", async () => {
      const { service } = setup({ privateKey: "" });

      await expect(service.sign({ subject: "build_1", access: ACCESS })).rejects.toMatchObject(NOT_CONFIGURED);
    });

    it("throws when the certificate is not the key's", async () => {
      const { service } = setup({ certificate: createSelfSignedCertificate().certificatePem });

      await expect(service.sign({ subject: "build_1", access: ACCESS })).rejects.toThrow(
        "The registry token certificate does not belong to the registry token key"
      );
    });
  });

  describe("signConsolePullToken", () => {
    it("signs Console a one-minute pull token on the App's repository", async () => {
      const { service, signing } = setup({});

      const token = (await service.signConsolePullToken("app-1")) as string;
      const { payload } = await jwtVerify(token, signing.publicKey, { currentDate: NOW });

      expect(payload).toMatchObject({
        sub: "console-api",
        exp: NOW.getTime() / 1000 + 60,
        access: [{ type: "repository", name: "apps/app-1", actions: ["pull"] }]
      });
    });

    it("returns undefined when token auth is not configured", async () => {
      const { service } = setup({ issuer: "" });

      expect(await service.signConsolePullToken("app-1")).toBeUndefined();
    });
  });

  describe("signConsolePruneToken", () => {
    it("signs Console's pruner a one-minute token that pulls and deletes on the App's repository only", async () => {
      const { service, signing } = setup({});

      const token = (await service.signConsolePruneToken("app-1")) as string;
      const { payload } = await jwtVerify(token, signing.publicKey, { currentDate: NOW });

      expect(payload).toMatchObject({
        sub: "console-pruner",
        exp: NOW.getTime() / 1000 + 60,
        access: [{ type: "repository", name: "apps/app-1", actions: ["pull", "delete"] }]
      });
    });

    it("returns undefined when token auth is not configured", async () => {
      const { service } = setup({ issuer: "" });

      expect(await service.signConsolePruneToken("app-1")).toBeUndefined();
    });
  });

  function setup(input: { privateKey?: string; certificate?: string; service?: string; issuer?: string; ttlSeconds?: string }) {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const signing = createSelfSignedCertificate();
    const config = envSchema.parse({
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_PRIVATE_KEY: input.privateKey ?? signing.privateKeyPem,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_CERTIFICATE: input.certificate ?? signing.certificatePem,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_SERVICE: input.service ?? "registry.example.com",
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_ISSUER: input.issuer ?? "console-api",
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS: input.ttlSeconds
    });

    return { service: new RegistryTokenService(config), signing };
  }
});
