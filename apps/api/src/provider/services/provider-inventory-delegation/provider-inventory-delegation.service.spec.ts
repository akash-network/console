import type { LoggerService } from "@akashnetwork/logging";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { ProviderInventoryDelegationService } from "./provider-inventory-delegation.service";

describe(ProviderInventoryDelegationService.name, () => {
  describe("read", () => {
    it("reads from legacy without asking provider inventory while the flag is off", async () => {
      const { service, featureFlagsService, fromProviderInventory, fromLegacy } = setup({ isEnabled: false });

      expect(await service.read({ flag: FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA, route: "/v1/graph", fromProviderInventory, fromLegacy })).toBe("legacy");
      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA);
      expect(fromProviderInventory).not.toHaveBeenCalled();
    });

    it("reads from provider inventory without touching legacy while the flag is on", async () => {
      const { service, featureFlagsService, fromProviderInventory, fromLegacy, logger } = setup({ isEnabled: true });

      expect(await service.read({ flag: FeatureFlags.PROVIDER_INVENTORY_GPU_BREAKDOWN, route: "/v1/graph", fromProviderInventory, fromLegacy })).toBe(
        "provider-inventory"
      );
      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.PROVIDER_INVENTORY_GPU_BREAKDOWN);
      expect(fromLegacy).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("falls back to legacy and logs the route when provider inventory fails", async () => {
      const error = new Error("Provider inventory returned 500");
      const { service, fromProviderInventory, fromLegacy, logger, createLogger } = setup({ isEnabled: true });
      fromProviderInventory.mockRejectedValue(error);

      expect(await service.read({ flag: FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA, route: "/v1/graph", fromProviderInventory, fromLegacy })).toBe("legacy");
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/graph", error });
      expect(createLogger).toHaveBeenCalledWith({ context: ProviderInventoryDelegationService.name });
    });

    it("lets a legacy failure through after provider inventory failed", async () => {
      const { service, fromProviderInventory, fromLegacy } = setup({ isEnabled: true });
      fromProviderInventory.mockRejectedValue(new Error("Provider inventory timed out"));
      fromLegacy.mockRejectedValue(new Error("chain database unavailable"));

      await expect(service.read({ flag: FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA, route: "/v1/graph", fromProviderInventory, fromLegacy })).rejects.toThrow(
        "chain database unavailable"
      );
    });
  });

  function setup(input: { isEnabled: boolean }) {
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabled.mockReturnValue(input.isEnabled);
    const logger = mock<LoggerService>();
    const createLogger = vi.fn().mockReturnValue(logger);
    const fromProviderInventory = vi.fn<() => Promise<string>>().mockResolvedValue("provider-inventory");
    const fromLegacy = vi.fn<() => Promise<string>>().mockResolvedValue("legacy");
    const service = new ProviderInventoryDelegationService(featureFlagsService, createLogger);

    return { service, featureFlagsService, logger, createLogger, fromProviderInventory, fromLegacy };
  }
});
