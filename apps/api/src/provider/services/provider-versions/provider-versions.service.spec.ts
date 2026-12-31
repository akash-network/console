import type { LoggerService } from "@akashnetwork/logging";
import { subMinutes } from "date-fns";
import type { Sequelize } from "sequelize";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import MemoryCacheEngine from "@src/caching/memoryCacheEngine";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { ProviderConfig } from "@src/provider/providers/config.provider";
import { ProviderInventoryDelegationService } from "@src/provider/services/provider-inventory-delegation/provider-inventory-delegation.service";
import type { ProviderInventoryStateHttpService } from "@src/provider/services/provider-inventory-state-http/provider-inventory-state-http.service";
import { ProviderVersionsService } from "./provider-versions.service";

import { createProviderState } from "@test/seeders/provider-state.seeder";

const NOW = new Date("2026-12-20T12:00:00.000Z");

describe(ProviderVersionsService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("getProviderVersions", () => {
    it("groups the hosts provider inventory saw online within the grace period by akash version, newest first and unknown last", async () => {
      const { service, providerInventoryStateHttpService, featureFlagsService, chainDb } = setup({ isProviderInventoryEnabled: true });
      providerInventoryStateHttpService.findProviderStates.mockResolvedValue([
        createProviderState({ hostUri: "https://a.example.com", akashVersion: "0.6.4", isOnline: true }),
        createProviderState({ hostUri: "https://b.example.com", akashVersion: "0.8.0", isOnline: false, lastSeenAt: subMinutes(NOW, 180).toISOString() }),
        createProviderState({ hostUri: "https://c.example.com", akashVersion: "0.6.4", isOnline: true, lastSeenAt: null }),
        createProviderState({ hostUri: "https://d.example.com", akashVersion: null, isOnline: true }),
        createProviderState({ hostUri: "https://e.example.com", akashVersion: "0.8.0", isOnline: false, lastSeenAt: subMinutes(NOW, 181).toISOString() }),
        createProviderState({ hostUri: "https://f.example.com", akashVersion: "0.8.0", isOnline: false, lastSeenAt: null })
      ]);

      const versions = await service.getProviderVersions();

      expect(Object.keys(versions)).toEqual(["0.8.0", "0.6.4", "<UNKNOWN>"]);
      expect(versions).toEqual({
        "0.8.0": { version: "0.8.0", count: 1, ratio: 0.25, providers: ["https://b.example.com"] },
        "0.6.4": { version: "0.6.4", count: 2, ratio: 0.5, providers: ["https://a.example.com", "https://c.example.com"] },
        "<UNKNOWN>": { version: "<UNKNOWN>", count: 1, ratio: 0.25, providers: ["https://d.example.com"] }
      });
      expect(providerInventoryStateHttpService.findProviderStates).toHaveBeenCalledExactlyOnceWith();
      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.PROVIDER_INVENTORY_PROVIDERS);
      expect(chainDb.query).not.toHaveBeenCalled();
    });

    it("counts a host several providers share once", async () => {
      const { service, providerInventoryStateHttpService } = setup({ isProviderInventoryEnabled: true });
      providerInventoryStateHttpService.findProviderStates.mockResolvedValue([
        createProviderState({ hostUri: "https://shared.example.com", akashVersion: "0.6.4", isOnline: true }),
        createProviderState({ hostUri: "https://shared.example.com", akashVersion: "0.6.4", isOnline: true })
      ]);

      expect(await service.getProviderVersions()).toEqual({ "0.6.4": { version: "0.6.4", count: 1, ratio: 1, providers: ["https://shared.example.com"] } });
    });

    it("falls back to the chain database and logs the route when provider inventory fails", async () => {
      const { service, providerInventoryStateHttpService, chainDb, logger } = setup({ isProviderInventoryEnabled: true });
      const error = new Error("Provider inventory returned 500");
      providerInventoryStateHttpService.findProviderStates.mockRejectedValue(error);
      chainDb.query.mockResolvedValue([{ hostUri: "https://a.example.com", akashVersion: "0.6.4" }] as never);

      expect(await service.getProviderVersions()).toEqual({ "0.6.4": { version: "0.6.4", count: 1, ratio: 1, providers: ["https://a.example.com"] } });
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/provider-versions", error });
    });

    it("reads the chain database with the grace period without asking provider inventory while the flag is off", async () => {
      const { service, providerInventoryStateHttpService, chainDb } = setup({ isProviderInventoryEnabled: false });
      chainDb.query.mockResolvedValue([] as never);

      expect(await service.getProviderVersions()).toEqual({});
      expect(chainDb.query).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ replacements: { grace_date: subMinutes(NOW, 180) } }));
      expect(providerInventoryStateHttpService.findProviderStates).not.toHaveBeenCalled();
    });
  });

  function setup(input: { isProviderInventoryEnabled: boolean }) {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    MemoryCacheEngine.clearAllCaches();
    const chainDb = mock<Sequelize>();
    const config = mock<ProviderConfig>({ PROVIDER_UPTIME_GRACE_PERIOD_MINUTES: 180 });
    const providerInventoryStateHttpService = mock<ProviderInventoryStateHttpService>();
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabled.mockReturnValue(input.isProviderInventoryEnabled);
    const logger = mock<LoggerService>();
    const service = new ProviderVersionsService(
      chainDb,
      config,
      providerInventoryStateHttpService,
      new ProviderInventoryDelegationService(featureFlagsService, () => logger)
    );

    return { service, chainDb, providerInventoryStateHttpService, featureFlagsService, logger };
  }
});
