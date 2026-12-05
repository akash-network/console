import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";
import { PayloadType, type Unleash, type UnleashConfig, type Variant } from "unleash-client";

import type { ClientInfoContextVariables } from "@src/middlewares/clientInfoMiddleware";
import type { CoreConfig } from "../../config/env.config";
import type { CoreConfigService } from "../core-config/core-config.service";
import type { ExecutionContextService } from "../execution-context/execution-context.service";
import type { FeatureFlagValue } from "./feature-flags";
import { FeatureFlags } from "./feature-flags";
import { FeatureFlagsService } from "./feature-flags.service";

describe(FeatureFlagsService.name, () => {
  it("creates Unleash instance with correct config", async () => {
    const config = {
      UNLEASH_SERVER_API_URL: "http://localhost:4242/api",
      UNLEASH_SERVER_API_TOKEN: "default:development"
    } as const;
    const createClient = vi.fn(() => createUnleashMockClient());
    await setup({
      config,
      createClient
    });

    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({
        url: config.UNLEASH_SERVER_API_URL,
        customHeaders: { Authorization: config.UNLEASH_SERVER_API_TOKEN }
      })
    );
  });

  it("skips initialization if FEATURE_FLAGS_ENABLE_ALL is true", async () => {
    const createClient = vi.fn(() => createUnleashMockClient());
    const service = await setup({
      config: { FEATURE_FLAGS_ENABLE_ALL: true },
      skipInitialization: true,
      createClient
    });

    await service.initialize();

    expect(createClient).not.toHaveBeenCalled();
    expect(service.isEnabled(FeatureFlags.NOTIFICATIONS_ALERT_CREATE)).toBe(true);
  });

  it("throws an error if service was not initialized but trying to check feature flag", async () => {
    const service = await setup({ skipInitialization: true });
    expect(() => service.isEnabled(FeatureFlags.NOTIFICATIONS_ALERT_CREATE)).toThrow(/was not initialized/);
  });

  it("clears event listeners and destroys client when dispose is called", async () => {
    const client = createUnleashMockClient();
    const service = await setup({ createClient: () => client });

    service.dispose();

    expect(client.destroyWithFlush).toHaveBeenCalledTimes(1);
    expect(client.removeAllListeners).toHaveBeenCalledTimes(1);
  });

  describe("isEnabled", () => {
    it("passes user and environment specific context to Unleash", async () => {
      const client = createUnleashMockClient({
        isEnabledFeatureFlag: vi.fn(() => false)
      });
      const createClient = vi.fn(() => client);
      const currentUser = { id: "123" };
      const config = {
        DEPLOYMENT_ENV: "development",
        NODE_ENV: "development",
        NETWORK: "mainnet"
      } as const;
      const service = await setup({
        config,
        createClient,
        currentUser
      });

      service.isEnabled(FeatureFlags.NOTIFICATIONS_ALERT_CREATE);

      expect(client.isEnabled).toHaveBeenCalledWith(FeatureFlags.NOTIFICATIONS_ALERT_CREATE, {
        currentTime: expect.any(Date),
        userId: currentUser.id,
        sessionId: undefined,
        environment: config.DEPLOYMENT_ENV,
        properties: {
          chainNetwork: config.NETWORK
        }
      });
    });

    it("includes sessionId from Unleash cookie in context", async () => {
      const client = createUnleashMockClient({
        isEnabledFeatureFlag: vi.fn(() => false)
      });
      const createClient = vi.fn(() => client);
      const currentUser = { id: "123" };
      const config = {
        DEPLOYMENT_ENV: "development",
        NODE_ENV: "development",
        NETWORK: "mainnet"
      } as const;
      const service = await setup({
        config,
        createClient,
        currentUser,
        unleashSessionId: "test-session-123"
      });

      service.isEnabled(FeatureFlags.NOTIFICATIONS_ALERT_CREATE);

      expect(client.isEnabled).toHaveBeenCalledWith(FeatureFlags.NOTIFICATIONS_ALERT_CREATE, {
        currentTime: expect.any(Date),
        userId: currentUser.id,
        sessionId: "test-session-123",
        environment: config.DEPLOYMENT_ENV,
        properties: {
          chainNetwork: config.NETWORK
        }
      });
    });

    it("evaluates the flag for the user it is given instead of the current user", async () => {
      const client = createUnleashMockClient({
        isEnabledFeatureFlag: vi.fn(() => false)
      });
      const service = await setup({ createClient: () => client, currentUser: { id: "current-user" } });

      service.isEnabled(FeatureFlags.ACCOUNT_DELETION, { userId: "token-owner" });

      expect(client.isEnabled).toHaveBeenCalledWith(FeatureFlags.ACCOUNT_DELETION, expect.objectContaining({ userId: "token-owner" }));
    });

    it("returns false when feature flag is disabled", async () => {
      const createClient = vi.fn(() =>
        createUnleashMockClient({
          isEnabledFeatureFlag: () => false
        })
      );
      const service = await setup({ createClient });
      const result = service.isEnabled(FeatureFlags.NOTIFICATIONS_ALERT_CREATE);

      expect(result).toBe(false);
    });

    it("return true when feature flag is enabled", async () => {
      const createClient = vi.fn(() =>
        createUnleashMockClient({
          isEnabledFeatureFlag: () => true
        })
      );
      const service = await setup({ createClient });
      const result = service.isEnabled(FeatureFlags.NOTIFICATIONS_ALERT_CREATE);

      expect(result).toBe(true);
    });

    it("returns true for all feature flags if FEATURE_FLAGS_ENABLE_ALL is true", async () => {
      const service = await setup({ config: { FEATURE_FLAGS_ENABLE_ALL: true } });
      expect(service.isEnabled(`unknown-flag-${Date.now()}` as FeatureFlagValue)).toBe(true);
    });
  });

  describe("isEnabledForSubject", () => {
    it("evaluates the flag for the subject alone, leaving out the current user and the session cookie", async () => {
      const client = createUnleashMockClient({ isEnabledFeatureFlag: vi.fn(() => false) });
      const config = { DEPLOYMENT_ENV: "production", NETWORK: "mainnet" } as const;
      const service = await setup({ config, createClient: () => client, currentUser: { id: "job-user" }, unleashSessionId: "caller-session" });

      service.isEnabledForSubject(FeatureFlags.BLOCKED_EMAIL_DOMAIN_ENFORCEMENT, "example.com");

      expect(client.isEnabled).toHaveBeenCalledWith(FeatureFlags.BLOCKED_EMAIL_DOMAIN_ENFORCEMENT, {
        currentTime: expect.any(Date),
        userId: "example.com",
        sessionId: undefined,
        environment: config.DEPLOYMENT_ENV,
        properties: {
          chainNetwork: config.NETWORK
        }
      });
    });

    it.each([true, false])("answers what Unleash decides for the subject (%s)", async isEnabled => {
      const service = await setup({ createClient: () => createUnleashMockClient({ isEnabledFeatureFlag: () => isEnabled }) });

      expect(service.isEnabledForSubject(FeatureFlags.TRIAL_FINGERPRINT_CHECK, "user-id")).toBe(isEnabled);
    });

    it("returns true without a client when FEATURE_FLAGS_ENABLE_ALL is true", async () => {
      const service = await setup({ config: { FEATURE_FLAGS_ENABLE_ALL: true }, skipInitialization: true });

      expect(service.isEnabledForSubject(FeatureFlags.TRIAL_FINGERPRINT_CHECK, "user-id")).toBe(true);
    });

    it("throws when the service was not initialized", async () => {
      const service = await setup({ skipInitialization: true });

      expect(() => service.isEnabledForSubject(FeatureFlags.TRIAL_FINGERPRINT_CHECK, "user-id")).toThrow(/was not initialized/);
    });
  });

  describe("getVariantPayload", () => {
    it("returns the payload of the enabled variant, sticky to the flag rather than the caller", async () => {
      const client = createUnleashMockClient({ variant: { name: "rules", enabled: true, payload: { type: PayloadType.JSON, value: '{"minUsd":1}' } } });
      const config = { DEPLOYMENT_ENV: "production", NETWORK: "mainnet" } as const;
      const service = await setup({ config, createClient: () => client, currentUser: { id: "caller" }, unleashSessionId: "caller-session" });

      expect(service.getVariantPayload(FeatureFlags.GPU_REQUEST_ROUTING)).toBe('{"minUsd":1}');
      expect(client.getVariant).toHaveBeenCalledWith(FeatureFlags.GPU_REQUEST_ROUTING, {
        currentTime: expect.any(Date),
        userId: undefined,
        sessionId: FeatureFlags.GPU_REQUEST_ROUTING,
        environment: config.DEPLOYMENT_ENV,
        properties: { chainNetwork: config.NETWORK }
      });
    });

    it("returns nothing when the variant is disabled", async () => {
      const client = createUnleashMockClient({ variant: { name: "disabled", enabled: false, payload: { type: PayloadType.JSON, value: "{}" } } });
      const service = await setup({ createClient: () => client });

      expect(service.getVariantPayload(FeatureFlags.GPU_REQUEST_ROUTING)).toBeUndefined();
    });

    it("returns nothing when the variant carries no payload", async () => {
      const client = createUnleashMockClient({ variant: { name: "rules", enabled: true } });
      const service = await setup({ createClient: () => client });

      expect(service.getVariantPayload(FeatureFlags.GPU_REQUEST_ROUTING)).toBeUndefined();
    });

    it("returns nothing without a client when FEATURE_FLAGS_ENABLE_ALL is true", async () => {
      const service = await setup({ config: { FEATURE_FLAGS_ENABLE_ALL: true }, skipInitialization: true });

      expect(service.getVariantPayload(FeatureFlags.GPU_REQUEST_ROUTING)).toBeUndefined();
    });

    it("throws when the service was not initialized", async () => {
      const service = await setup({ skipInitialization: true });

      expect(() => service.getVariantPayload(FeatureFlags.GPU_REQUEST_ROUTING)).toThrow(/was not initialized/);
    });
  });

  async function setup(input: {
    config?: Partial<CoreConfig>;
    createClient?: (config: UnleashConfig) => Unleash;
    currentUser?: { id: string };
    httpClientInfo?: ClientInfoContextVariables["clientInfo"];
    unleashSessionId?: string;
    skipInitialization?: boolean;
  }) {
    const service = new FeatureFlagsService(
      mock<CoreConfigService>({
        get: (key: string) =>
          (
            ({
              FEATURE_FLAGS_ENABLE_ALL: false,
              UNLEASH_SERVER_API_URL: "http://localhost:4242/api",
              UNLEASH_SERVER_API_TOKEN: "default:development",
              DEPLOYMENT_ENV: "development",
              NODE_ENV: "development",
              NETWORK: "mainnet",
              ...input.config
            }) as Record<string, any>
          )[key]
      }),
      mock<ExecutionContextService>({
        get: (key: string) =>
          (
            ({
              CURRENT_USER: input.currentUser ?? { id: "123" },
              HTTP_CONTEXT: {
                get: (key: string) =>
                  (
                    ({
                      clientInfo: input.httpClientInfo
                    }) as Record<string, unknown>
                  )[key],
                req: {
                  header: (headerName: string) => {
                    if (headerName === "cookie" && input.unleashSessionId) {
                      return `unleash-session-id=${input.unleashSessionId}`;
                    }
                    return undefined;
                  }
                }
              }
            }) as any
          )[key]
      }),
      input.createClient ?? (() => createUnleashMockClient())
    );

    if (!input.skipInitialization) {
      await service.initialize();
    }

    return service;
  }

  function createUnleashMockClient(input?: { isEnabledFeatureFlag?: (featureFlag: FeatureFlagValue) => boolean; variant?: Variant }) {
    return mock<Unleash>({
      once(event: string | symbol, callback: () => void) {
        if (event === "synchronized") {
          process.nextTick(callback);
        }
        return this as Unleash;
      },
      isEnabled: input?.isEnabledFeatureFlag ? input.isEnabledFeatureFlag : () => false,
      getVariant: vi.fn(() => ({ featureEnabled: true, ...(input?.variant ?? { name: "disabled", enabled: false }) }))
    });
  }
});
