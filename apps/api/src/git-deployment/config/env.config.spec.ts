import { describe, expect, it } from "bun:test";

import { envSchema } from "./env.config";

describe("git deployment envSchema", () => {
  describe("GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS", () => {
    it("lets registry tokens live five minutes by default", () => {
      expect(envSchema.parse({}).GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS).toBe(300);
    });

    it("reads the lifetime set", () => {
      expect(envSchema.parse({ GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS: "120" }).GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS).toBe(120);
    });

    it("reads a lifetime of fifteen minutes, the longest allowed", () => {
      expect(envSchema.parse({ GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS: "900" }).GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS).toBe(900);
    });

    it.each(["0", "-1", "1.5", "five", "901"])("refuses the lifetime %j", ttl => {
      expect(envSchema.safeParse({ GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS: ttl }).success).toBe(false);
    });
  });

  it("leaves registry token signing unset when its settings are blank", () => {
    const config = envSchema.parse({
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_PRIVATE_KEY: "",
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_CERTIFICATE: "",
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_SERVICE: "",
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_ISSUER: "",
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS: ""
    });

    expect(config).toMatchObject({
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_PRIVATE_KEY: undefined,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_CERTIFICATE: undefined,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_SERVICE: undefined,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_ISSUER: undefined,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS: 300
    });
  });

  describe("GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB and GIT_DEPLOYMENTS_MAX_IMAGE_MB", () => {
    it("accepts the default limits", () => {
      const result = envSchema.safeParse({});

      expect(result.success).toBe(true);
    });

    it("accepts a trial limit equal to the paid limit", () => {
      const result = envSchema.safeParse({ GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB: "1024", GIT_DEPLOYMENTS_MAX_IMAGE_MB: "1024" });

      expect(result.success).toBe(true);
    });

    it("rejects a trial limit above the paid limit", () => {
      const result = envSchema.safeParse({ GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB: "1025", GIT_DEPLOYMENTS_MAX_IMAGE_MB: "1024" });

      expect(result.error?.issues).toEqual([
        expect.objectContaining({
          code: "custom",
          path: ["GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB"],
          message:
            "GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB (1025) must not exceed GIT_DEPLOYMENTS_MAX_IMAGE_MB (1024), otherwise a free trial gets a higher image size limit than a paid account"
        })
      ]);
    });
  });
});
