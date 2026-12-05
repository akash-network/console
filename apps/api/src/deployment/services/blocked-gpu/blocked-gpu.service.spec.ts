import type { SDLInput } from "@akashnetwork/chain-sdk";
import { MsgCreateDeployment } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { describe, expect, it } from "bun:test";
import { mock } from "@akashnetwork/dev-config/test/mock";

import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { BlockedGpuService } from "./blocked-gpu.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createBid } from "@test/seeders/bid.seeder";

describe(BlockedGpuService.name, () => {
  describe("findInSdl", () => {
    it("returns matching GPUs when the SDL requests a blocked model", () => {
      const { service } = setup({ blockedGpuModels: ["nvidia/h100"] });

      expect(service.findInSdl(buildSdlWithGpu("nvidia", "h100"))).toEqual([{ vendor: "nvidia", model: "h100" }]);
    });

    it("returns empty when no requested GPU matches the blocked-set", () => {
      const { service } = setup({ blockedGpuModels: ["nvidia/h100"] });

      expect(service.findInSdl(buildSdlWithGpu("nvidia", "rtx-4090"))).toEqual([]);
    });

    it("returns empty when the blocked-set is empty", () => {
      const { service } = setup({ blockedGpuModels: [] });

      expect(service.findInSdl(buildSdlWithGpu("nvidia", "h100"))).toEqual([]);
    });
  });

  describe("findInGroupSpecs", () => {
    it("returns matching GPUs when groups request a blocked model", () => {
      const { service } = setup({ blockedGpuModels: ["nvidia/h100"] });
      const groups = MsgCreateDeployment.fromPartial({
        groups: [
          {
            name: "test",
            resources: [
              {
                resource: {
                  id: 1,
                  gpu: {
                    units: { val: BigInt(1) },
                    attributes: [{ key: "vendor/nvidia/model/h100", value: "true" }]
                  }
                },
                count: 1
              }
            ]
          }
        ]
      }).groups;

      expect(service.findInGroupSpecs(groups)).toEqual([{ vendor: "nvidia", model: "h100" }]);
    });

    it("returns empty when the blocked-set is empty", () => {
      const { service } = setup({ blockedGpuModels: [] });

      expect(service.findInGroupSpecs([])).toEqual([]);
    });
  });

  describe("findInBid", () => {
    it("returns matching GPUs when the bid offers a blocked model", () => {
      const { service } = setup({ blockedGpuModels: ["nvidia/h100"] });
      const bid = createBid();
      bid.bid.resources_offer[0].resources.gpu = {
        units: { val: "1" },
        attributes: [{ key: "vendor/nvidia/model/h100", value: "true" }]
      };

      expect(service.findInBid(bid)).toEqual([{ vendor: "nvidia", model: "h100" }]);
    });

    it("returns empty when the offered GPU is not blocked", () => {
      const { service } = setup({ blockedGpuModels: ["nvidia/h100"] });
      const bid = createBid();
      bid.bid.resources_offer[0].resources.gpu = {
        units: { val: "1" },
        attributes: [{ key: "vendor/nvidia/model/rtx-4090", value: "true" }]
      };

      expect(service.findInBid(bid)).toEqual([]);
    });
  });

  describe("hasBlockedModels", () => {
    it("returns true when the config lists at least one model", () => {
      const { service } = setup({ blockedGpuModels: ["nvidia/h100"] });

      expect(service.hasBlockedModels()).toBe(true);
    });

    it("returns false when the config is empty", () => {
      const { service } = setup({ blockedGpuModels: [] });

      expect(service.hasBlockedModels()).toBe(false);
    });
  });

  describe("isBlocked", () => {
    it("returns true when the GPU is on the blocked list", () => {
      const { service } = setup({ blockedGpuModels: ["nvidia/h100"] });

      expect(service.isBlocked({ vendor: "nvidia", model: "h100" })).toBe(true);
    });

    it("returns false when the GPU is not on the blocked list", () => {
      const { service } = setup({ blockedGpuModels: ["nvidia/h100"] });

      expect(service.isBlocked({ vendor: "nvidia", model: "v100" })).toBe(false);
    });

    it("returns false when the blocked list is empty", () => {
      const { service } = setup({ blockedGpuModels: [] });

      expect(service.isBlocked({ vendor: "nvidia", model: "h100" })).toBe(false);
    });
  });

  describe("isEveryGpuBlocked", () => {
    it("is true when the trial GPU flag is on", () => {
      const { service } = setup({ blockedGpuModels: [], isEveryGpuBlocked: true });

      expect(service.isEveryGpuBlocked()).toBe(true);
    });

    it("is false when the trial GPU flag is off", () => {
      const { service } = setup({ blockedGpuModels: ["nvidia/h100"] });

      expect(service.isEveryGpuBlocked()).toBe(false);
    });
  });

  describe("excludeUnleasableGpuGroups", () => {
    it("drops the GPU groups when GPUs are turned off for the trial", () => {
      const { service } = setup({ blockedGpuModels: [], isEveryGpuBlocked: true });
      const gpuGroup = buildGroupSpec({ gpuUnits: 1 });
      const cpuGroup = buildGroupSpec({ gpuUnits: 0 });

      expect(service.excludeUnleasableGpuGroups([gpuGroup, cpuGroup])).toEqual([cpuGroup]);
    });

    it("keeps every group while GPUs stay on for the trial", () => {
      const { service } = setup({ blockedGpuModels: ["nvidia/h100"] });
      const gpuGroup = buildGroupSpec({ gpuUnits: 1 });
      const cpuGroup = buildGroupSpec({ gpuUnits: 0 });

      expect(service.excludeUnleasableGpuGroups([gpuGroup, cpuGroup])).toEqual([gpuGroup, cpuGroup]);
    });

    it.each([
      { case: "GPUs are turned off", isEveryGpuBlocked: true },
      { case: "GPUs stay on", isEveryGpuBlocked: false }
    ])("returns no groups for a missing list when $case", ({ isEveryGpuBlocked }) => {
      const { service } = setup({ blockedGpuModels: [], isEveryGpuBlocked });

      expect(service.excludeUnleasableGpuGroups(undefined)).toEqual([]);
    });
  });

  describe("formatList", () => {
    it("renders a comma-separated label list", () => {
      const { service } = setup({ blockedGpuModels: [] });

      expect(
        service.formatList([
          { vendor: "nvidia", model: "h100" },
          { vendor: "nvidia", model: "a100" }
        ])
      ).toBe("Nvidia H100, Nvidia A100");
    });

    it("returns an empty string for an empty list", () => {
      const { service } = setup({ blockedGpuModels: [] });

      expect(service.formatList([])).toBe("");
    });
  });

  function setup(input: { blockedGpuModels: string[]; isEveryGpuBlocked?: boolean }) {
    const billingConfig = mockConfigService<BillingConfigService>({
      MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS: input.blockedGpuModels
    });
    const featureFlags = mock<FeatureFlagsService>();
    featureFlags.isEnabled.mockImplementation(flag => flag === FeatureFlags.TRIAL_GPU_DISABLED && !!input.isEveryGpuBlocked);
    const service = new BlockedGpuService(billingConfig, featureFlags);
    return { service, billingConfig };
  }

  function buildGroupSpec({ gpuUnits }: { gpuUnits: number }) {
    return MsgCreateDeployment.fromPartial({
      groups: [{ name: `group-${gpuUnits}`, resources: [{ resource: { id: 1, gpu: { units: { val: BigInt(gpuUnits) }, attributes: [] } }, count: 1 }] }]
    }).groups[0];
  }

  function buildSdlWithGpu(vendor: string, model: string): SDLInput {
    return {
      version: "2.0",
      services: {},
      profiles: {
        compute: {
          web: {
            resources: {
              cpu: { units: "0.5" },
              memory: { size: "512Mi" },
              storage: { size: "1Gi" },
              gpu: {
                units: 1,
                attributes: {
                  vendor: {
                    [vendor]: [{ model }]
                  }
                }
              }
            }
          }
        },
        placement: {}
      },
      deployment: {}
    } as unknown as SDLInput;
  }
});
