import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import { type BidScreeningRequest, BidScreeningRequestSchema } from "@src/bid-screening/http-schemas/bid-screening.schema";
import type { BidScreeningConfig } from "@src/bid-screening/providers/config.provider";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { GpuBidCheckRepository, PricingBotCheckHistory, UserDeploymentMisses } from "@src/deployment/repositories/gpu-bid-check/gpu-bid-check.repository";
import { findRequestedGpuModels, ProviderGpuBiddingService } from "./provider-gpu-bidding.service";

const H100 = { vendor: "nvidia", model: "h100" };
const A100 = { vendor: "nvidia", model: "a100" };

describe(ProviderGpuBiddingService.name, () => {
  describe("addBidding", () => {
    it("reads the history of every listed provider for the requested models over the last 48 hours, and their last bid over the last 30 days", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });
      try {
        const { service, gpuBidCheckRepository } = setup();

        await service.addBidding(aScreening("akash1first", "akash1second"), [H100, A100]);

        expect(gpuBidCheckRepository.findPricingBotHistory).toHaveBeenCalledWith({
          providers: ["akash1first", "akash1second"],
          models: [H100, A100],
          since: new Date("2026-10-17T12:00:00Z"),
          lastBidSince: new Date("2026-09-19T12:00:00Z")
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("flags a provider listed on every check of the last 48 hours, at least 3, that bid on none", async () => {
      const { service } = setup({ history: [aHistory({ checks: 3, screenedChecks: 3 })] });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: true, lastCheckBidAt: null }));
    });

    it("does not flag a provider with fewer than 3 checks", async () => {
      const { service } = setup({ history: [aHistory({ checks: 2, screenedChecks: 2 })] });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: false, lastCheckBidAt: null }));
    });

    it("does not flag a provider some of the checks did not list", async () => {
      const { service } = setup({ history: [aHistory({ checks: 4, screenedChecks: 3 })] });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: false, lastCheckBidAt: null }));
    });

    it("does not flag a provider that bid on a check since", async () => {
      const lastBidAt = new Date("2026-10-19T06:01:30Z");
      const { service } = setup({ history: [aHistory({ checks: 8, screenedChecks: 8, bidSinceCutoff: true, lastBidAt })] });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(
        withBidding({ isNotBidding: false, lastCheckBidAt: "2026-10-19T06:01:30.000Z" })
      );
    });

    it("does not flag a provider that bid on another of the requested models", async () => {
      const { service } = setup({
        history: [aHistory({ ...H100, checks: 3, screenedChecks: 3 }), aHistory({ ...A100, checks: 1, screenedChecks: 0, bidSinceCutoff: true })]
      });

      expect(await service.addBidding(aScreening("akash1provider"), [H100, A100])).toEqual(withBidding({ isNotBidding: false, lastCheckBidAt: null }));
    });

    it("flags a provider silent on one requested model and quiet on the other", async () => {
      const { service } = setup({
        history: [aHistory({ ...H100, checks: 3, screenedChecks: 3 }), aHistory({ ...A100, checks: 8, screenedChecks: 2 })]
      });

      expect(await service.addBidding(aScreening("akash1provider"), [H100, A100])).toEqual(withBidding({ isNotBidding: true, lastCheckBidAt: null }));
    });

    it("reports the latest bid across the requested models", async () => {
      const { service } = setup({
        history: [
          aHistory({ ...H100, lastBidAt: new Date("2026-10-01T00:00:00Z") }),
          aHistory({ ...A100, lastBidAt: new Date("2026-10-05T00:00:00Z") }),
          aHistory({ vendor: "nvidia", model: "l40s", lastBidAt: null })
        ]
      });

      expect(await service.addBidding(aScreening("akash1provider"), [H100, A100])).toEqual(
        withBidding({ isNotBidding: false, lastCheckBidAt: "2026-10-05T00:00:00.000Z" })
      );
    });

    it("reads the user deployments every listed provider missed on the requested models over the last 2 hours", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });
      try {
        const { service, gpuBidCheckRepository } = setup();

        await service.addBidding(aScreening("akash1first", "akash1second"), [H100, A100]);

        expect(gpuBidCheckRepository.findUserDeploymentMissesSinceLastBid).toHaveBeenCalledWith({
          providers: ["akash1first", "akash1second"],
          models: [H100, A100],
          since: new Date("2026-10-19T10:00:00Z")
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("flags a provider that bid on none of the last 3 user deployments, from 2 deployers, it was listed for", async () => {
      const { service } = setup({ misses: [aMiss({ missedDeployments: 3, missedDeployers: 2 })] });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: true, lastCheckBidAt: null }));
    });

    it("logs the providers silent on user deployments it flags", async () => {
      const { service, logger } = setup({
        misses: [aMiss({ provider: "akash1silent", missedDeployments: 3, missedDeployers: 2 }), aMiss({ provider: "akash1bidding", missedDeployments: 1 })]
      });

      await service.addBidding(aScreening("akash1bidding", "akash1silent"), [H100]);

      expect(logger.info).toHaveBeenCalledWith({ event: "PROVIDERS_SILENT_ON_USER_DEPLOYMENTS", providers: ["akash1silent"], models: [H100], mode: "enforce" });
    });

    it("logs nothing while no listed provider is silent on user deployments", async () => {
      const { service, logger } = setup({ misses: [aMiss({ missedDeployments: 2, missedDeployers: 2 })] });

      await service.addBidding(aScreening("akash1provider"), [H100]);

      expect(logger.info).not.toHaveBeenCalled();
    });

    it("only logs a provider silent on user deployments, without flagging it, in report mode", async () => {
      const { service, logger } = setup({ mode: "report", misses: [aMiss({ missedDeployments: 3, missedDeployers: 2 })] });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: false, lastCheckBidAt: null }));
      expect(logger.info).toHaveBeenCalledWith({
        event: "PROVIDERS_SILENT_ON_USER_DEPLOYMENTS",
        providers: ["akash1provider"],
        models: [H100],
        mode: "report"
      });
    });

    it("still flags a provider silent on checks in report mode", async () => {
      const { service } = setup({ mode: "report", history: [aHistory({ checks: 3, screenedChecks: 3 })] });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: true, lastCheckBidAt: null }));
    });

    it("reads no user deployment and flags on checks alone when the mode is off", async () => {
      const { service, gpuBidCheckRepository, logger } = setup({
        mode: "off",
        history: [aHistory({ provider: "akash1silent", checks: 3, screenedChecks: 3 })],
        misses: [aMiss({ missedDeployments: 3, missedDeployers: 2 })]
      });

      expect(await service.addBidding(aScreening("akash1provider", "akash1silent"), [H100])).toEqual({
        providers: [
          { owner: "akash1provider", isNotBidding: false, lastCheckBidAt: null },
          { owner: "akash1silent", isNotBidding: true, lastCheckBidAt: null }
        ]
      });
      expect(gpuBidCheckRepository.findUserDeploymentMissesSinceLastBid).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalled();
    });

    it("does not flag a provider that missed fewer than 3 user deployments", async () => {
      const { service } = setup({ misses: [aMiss({ missedDeployments: 2, missedDeployers: 2 })] });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: false, lastCheckBidAt: null }));
    });

    it("does not flag a provider on the user deployments of a single deployer, however many", async () => {
      const { service } = setup({ misses: [aMiss({ missedDeployments: 6, missedDeployers: 1 })] });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: false, lastCheckBidAt: null }));
    });

    it("flags a provider that missed enough user deployments since a bid of the last 2 hours", async () => {
      const { service } = setup({ misses: [aMiss({ missedDeployments: 3, missedDeployers: 2, bidSinceCutoff: true })] });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: true, lastCheckBidAt: null }));
    });

    it("flags a provider on its missed user deployments whatever it bid on a check before them", async () => {
      const lastBidAt = new Date("2026-10-19T06:01:30Z");
      const { service } = setup({
        history: [aHistory({ checks: 8, screenedChecks: 8, bidSinceCutoff: true, lastBidAt })],
        misses: [aMiss({ missedDeployments: 3, missedDeployers: 2 })]
      });

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(
        withBidding({ isNotBidding: true, lastCheckBidAt: "2026-10-19T06:01:30.000Z" })
      );
    });

    it("does not flag a provider that missed user deployments of one requested model and still bids on another", async () => {
      const { service } = setup({
        misses: [
          aMiss({ ...H100, missedDeployments: 3, missedDeployers: 2 }),
          aMiss({ ...A100, missedDeployments: 1, missedDeployers: 1, bidSinceCutoff: true })
        ]
      });

      expect(await service.addBidding(aScreening("akash1provider"), [H100, A100])).toEqual(withBidding({ isNotBidding: false, lastCheckBidAt: null }));
    });

    it("flags a provider that missed enough user deployments of every requested model it bid on before", async () => {
      const { service } = setup({
        misses: [
          aMiss({ ...H100, missedDeployments: 3, missedDeployers: 2 }),
          aMiss({ ...A100, missedDeployments: 4, missedDeployers: 3, bidSinceCutoff: true })
        ]
      });

      expect(await service.addBidding(aScreening("akash1provider"), [H100, A100])).toEqual(withBidding({ isNotBidding: true, lastCheckBidAt: null }));
    });

    it("flags a provider that missed user deployments of one requested model and drew none on the other", async () => {
      const { service } = setup({
        misses: [aMiss({ ...H100, missedDeployments: 3, missedDeployers: 2 }), aMiss({ ...A100, missedDeployments: 1, missedDeployers: 1 })]
      });

      expect(await service.addBidding(aScreening("akash1provider"), [H100, A100])).toEqual(withBidding({ isNotBidding: true, lastCheckBidAt: null }));
    });

    it("gives each provider its own missed user deployments", async () => {
      const { service } = setup({ misses: [aMiss({ provider: "akash1silent", missedDeployments: 3, missedDeployers: 2 })] });

      expect(await service.addBidding(aScreening("akash1bidding", "akash1silent"), [H100])).toEqual({
        providers: [
          { owner: "akash1bidding", isNotBidding: false, lastCheckBidAt: null },
          { owner: "akash1silent", isNotBidding: true, lastCheckBidAt: null }
        ]
      });
    });

    it("gives each provider its own history and an unflagged one when it has none", async () => {
      const { service } = setup({ history: [aHistory({ provider: "akash1silent", checks: 3, screenedChecks: 3 })] });

      expect(await service.addBidding(aScreening("akash1unchecked", "akash1silent"), [H100])).toEqual({
        providers: [
          { owner: "akash1unchecked", isNotBidding: false, lastCheckBidAt: null },
          { owner: "akash1silent", isNotBidding: true, lastCheckBidAt: null }
        ]
      });
    });

    it("keeps every other field of the screening and of its providers", async () => {
      const { service } = setup();
      const screening = { providers: [{ owner: "akash1provider", hostUri: "https://provider:8443", incidents: [] }], cursor: "next" };

      expect(await service.addBidding(screening, [H100])).toEqual({
        providers: [{ owner: "akash1provider", hostUri: "https://provider:8443", incidents: [], isNotBidding: false, lastCheckBidAt: null }],
        cursor: "next"
      });
    });

    it("returns a body that is not a screening as it is", async () => {
      const { service, gpuBidCheckRepository, logger } = setup();
      const body = { providers: [{ hostUri: "https://provider:8443" }] };

      expect(await service.addBidding(body, [H100])).toBe(body);
      expect(gpuBidCheckRepository.findPricingBotHistory).not.toHaveBeenCalled();
      expect(gpuBidCheckRepository.findUserDeploymentMissesSinceLastBid).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("reads the history for up to 10 requested models", async () => {
      const { service, gpuBidCheckRepository } = setup();
      const models = Array.from({ length: 10 }, (_, index) => ({ vendor: "nvidia", model: `model${index}` }));

      await service.addBidding(aScreening("akash1provider"), models);

      expect(gpuBidCheckRepository.findPricingBotHistory).toHaveBeenCalledWith(expect.objectContaining({ models }));
    });

    it("returns the screening as it is when it asks for more than 10 models", async () => {
      const { service, gpuBidCheckRepository } = setup();
      const screening = aScreening("akash1provider");
      const models = Array.from({ length: 11 }, (_, index) => ({ vendor: "nvidia", model: `model${index}` }));

      expect(await service.addBidding(screening, models)).toBe(screening);
      expect(gpuBidCheckRepository.findPricingBotHistory).not.toHaveBeenCalled();
      expect(gpuBidCheckRepository.findUserDeploymentMissesSinceLastBid).not.toHaveBeenCalled();
    });

    it("returns the screening as it is when the history cannot be read", async () => {
      const { service, gpuBidCheckRepository, logger } = setup();
      gpuBidCheckRepository.findPricingBotHistory.mockRejectedValue(new Error("database unavailable"));
      const screening = aScreening("akash1provider");

      expect(await service.addBidding(screening, [H100])).toBe(screening);
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_GPU_BIDDING_UNAVAILABLE", error: new Error("database unavailable") });
    });

    it("still flags a provider silent on checks when the missed user deployments cannot be read", async () => {
      const { service, gpuBidCheckRepository, logger } = setup({ history: [aHistory({ checks: 3, screenedChecks: 3 })] });
      gpuBidCheckRepository.findUserDeploymentMissesSinceLastBid.mockRejectedValue(new Error("database unavailable"));

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: true, lastCheckBidAt: null }));
      expect(logger.warn).toHaveBeenCalledWith({ event: "USER_DEPLOYMENT_MISSES_UNAVAILABLE", error: new Error("database unavailable") });
      expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: "PROVIDER_GPU_BIDDING_UNAVAILABLE" }));
    });

    it("does not flag a provider when the missed user deployments cannot be read in enforce mode", async () => {
      const { service, gpuBidCheckRepository } = setup({ history: [aHistory({ checks: 2, screenedChecks: 2 })] });
      gpuBidCheckRepository.findUserDeploymentMissesSinceLastBid.mockRejectedValue(new Error("database unavailable"));

      expect(await service.addBidding(aScreening("akash1provider"), [H100])).toEqual(withBidding({ isNotBidding: false, lastCheckBidAt: null }));
    });
  });

  it("logs under its own name", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: ProviderGpuBiddingService.name });
  });

  function aScreening(...owners: string[]) {
    return { providers: owners.map(owner => ({ owner })) };
  }

  function withBidding(bidding: { isNotBidding: boolean; lastCheckBidAt: string | null }) {
    return { providers: [{ owner: "akash1provider", ...bidding }] };
  }

  function aHistory(overrides: Partial<PricingBotCheckHistory> = {}): PricingBotCheckHistory {
    return { provider: "akash1provider", ...H100, checks: 0, screenedChecks: 0, bidSinceCutoff: false, lastBidAt: null, ...overrides };
  }

  function aMiss(overrides: Partial<UserDeploymentMisses> = {}): UserDeploymentMisses {
    return { provider: "akash1provider", ...H100, missedDeployments: 0, missedDeployers: 0, bidSinceCutoff: false, ...overrides };
  }

  function setup(
    input: { history?: PricingBotCheckHistory[]; misses?: UserDeploymentMisses[]; mode?: BidScreeningConfig["PROVIDER_SILENT_ON_USER_DEPLOYMENTS_MODE"] } = {}
  ) {
    const gpuBidCheckRepository = mock<GpuBidCheckRepository>();
    gpuBidCheckRepository.findPricingBotHistory.mockResolvedValue(input.history ?? []);
    gpuBidCheckRepository.findUserDeploymentMissesSinceLastBid.mockResolvedValue(input.misses ?? []);

    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const config: BidScreeningConfig = {
      PROVIDER_INVENTORY_API_URL: "http://provider-inventory",
      PROVIDER_SILENT_ON_USER_DEPLOYMENTS_MODE: input.mode ?? "enforce"
    };
    const service = new ProviderGpuBiddingService(gpuBidCheckRepository, config, createLogger);

    return { service, gpuBidCheckRepository, logger, createLogger };
  }
});

describe(findRequestedGpuModels.name, () => {
  it("reads the vendor and model of every gpu attribute, whatever follows the model", () => {
    const request = aRequest([
      { gpuUnits: 1, gpuKeys: ["vendor/nvidia/model/h100/ram/80Gi", "vendor/nvidia/model/a100", "vendor/amd/model/mi300x/interface/sxm"] }
    ]);

    expect(findRequestedGpuModels(request)).toEqual([H100, A100, { vendor: "amd", model: "mi300x" }]);
  });

  it("reads a model asked for by several resources once", () => {
    const request = aRequest([
      { gpuUnits: 1, gpuKeys: ["vendor/nvidia/model/h100/ram/80Gi"] },
      { gpuUnits: 2, gpuKeys: ["vendor/nvidia/model/h100"] }
    ]);

    expect(findRequestedGpuModels(request)).toEqual([H100]);
  });

  it("reads no model from a request for any model of a vendor", () => {
    expect(findRequestedGpuModels(aRequest([{ gpuUnits: 1, gpuKeys: ["vendor/nvidia/model/*", "vendor/nvidia"] }]))).toEqual([]);
  });

  it("reads no model from a resource that asks for no gpu", () => {
    expect(findRequestedGpuModels(aRequest([{ gpuUnits: 0, gpuKeys: ["vendor/nvidia/model/h100"] }, { gpuUnits: 1 }]))).toEqual([]);
  });

  it("reads no model from an attribute that does not ask for it, as provider inventory screens", () => {
    const request = aRequest([
      {
        gpuUnits: 1,
        gpuAttributes: [
          { key: "vendor/nvidia/model/h100", value: "false" },
          { key: "vendor/nvidia/model/a100", value: "true" }
        ]
      }
    ]);

    expect(findRequestedGpuModels(request)).toEqual([A100]);
  });

  it.each([["vendor/nvidia/model/h100*"], ["vendor/nvidia"]])("reads no model when a gpu also takes models no check covers: %s", openKey => {
    expect(findRequestedGpuModels(aRequest([{ gpuUnits: 1, gpuKeys: [openKey, "vendor/nvidia/model/a100"] }]))).toEqual([]);
  });

  it("reads the models of a gpu pinned to them while another gpu of the request takes any model", () => {
    const request = aRequest([
      { gpuUnits: 1, gpuKeys: ["vendor/nvidia/model/a100"] },
      { gpuUnits: 1, gpuKeys: ["vendor/nvidia/model/h100*"] },
      { gpuUnits: 1 }
    ]);

    expect(findRequestedGpuModels(request)).toEqual([A100]);
  });

  function aRequest(resources: Array<{ gpuUnits: number; gpuKeys?: string[]; gpuAttributes?: Array<{ key: string; value: string }> }>): BidScreeningRequest {
    return BidScreeningRequestSchema.parse({
      timezone: "UTC",
      resources: resources.map(({ gpuUnits, gpuKeys, gpuAttributes }, index) => ({
        resource: {
          id: index + 1,
          cpu: { units: { val: "1000" } },
          memory: { quantity: { val: "1073741824" } },
          gpu: { units: { val: String(gpuUnits) }, attributes: gpuAttributes ?? gpuKeys?.map(key => ({ key, value: "true" })) },
          storage: []
        },
        count: 1,
        price: { denom: "uact", amount: "1000" }
      }))
    });
  }
});
