import { describe, expect, it } from "vitest";

import { envSchema } from "./env.config";

describe("git deployment envSchema", () => {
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
