import { describe, expect, it } from "vitest";

import type { ReservedProvider } from "./reservationDeployPreview";
import { isSameModel, mockReservedProviders, PROVIDER_FEATURES, providerFeatures, providerFits, templateFit, vendorOfModel } from "./reservationDeployPreview";

describe("reservationDeployPreview", () => {
  describe(mockReservedProviders.name, () => {
    it("lists one provider per reservation with every reserved GPU free", () => {
      expect(mockReservedProviders([{ id: "r1", providerAddress: "akash1a", gpuModel: "H100", gpuCount: 8 }])).toEqual([
        { reservationId: "r1", address: "akash1a", gpuModel: "H100", reserved: 8, free: 8, features: providerFeatures("akash1a") }
      ]);
    });
  });

  describe(providerFeatures.name, () => {
    it("leaves out the one feature picked by the address's character sum", () => {
      expect(providerFeatures("a")).toEqual(["GPU interconnect", "Confidential compute", "IP endpoints"]);
      expect(providerFeatures("b")).toEqual(["GPU interconnect", "Persistent storage", "IP endpoints"]);
      expect(providerFeatures("c")).toEqual(["GPU interconnect", "Persistent storage", "Confidential compute"]);
      expect(providerFeatures("d")).toEqual(["Persistent storage", "Confidential compute", "IP endpoints"]);
    });

    it("gives the same features to the same address", () => {
      expect(providerFeatures("akash1provider")).toEqual(providerFeatures("akash1provider"));
      expect(providerFeatures("akash1provider")).toHaveLength(PROVIDER_FEATURES.length - 1);
    });
  });

  describe(isSameModel.name, () => {
    it("matches models ignoring case, spaces, the vendor, the form factor and the memory size on either side", () => {
      expect(isSameModel("H100 SXM", "h100")).toBe(true);
      expect(isSameModel("h100", "H-100 SXM")).toBe(true);
      expect(isSameModel("NVIDIA A100 80GB PCIe", "a100")).toBe(true);
      expect(isSameModel("A100", "h100")).toBe(false);
    });

    it("tells apart models whose names contain each other", () => {
      expect(isSameModel("B300", "gb300")).toBe(false);
      expect(isSameModel("GB300", "b300")).toBe(false);
      expect(isSameModel("H100", "gh100")).toBe(false);
      expect(isSameModel("GH200", "h200")).toBe(false);
    });

    it("matches nothing when the reserved model is blank", () => {
      expect(isSameModel("", "")).toBe(false);
      expect(isSameModel("NVIDIA", "nvidia")).toBe(false);
    });
  });

  describe(vendorOfModel.name, () => {
    it("reads the vendor from the name, or from the model family", () => {
      expect(vendorOfModel("NVIDIA L40S")).toBe("nvidia");
      expect(vendorOfModel("AMD Instinct")).toBe("amd");
      expect(vendorOfModel("H100 SXM")).toBe("nvidia");
      expect(vendorOfModel("GB200")).toBe("nvidia");
      expect(vendorOfModel("RTX 4090")).toBe("nvidia");
      expect(vendorOfModel("MI300X")).toBe("amd");
      expect(vendorOfModel("rx7900xtx")).toBe("amd");
    });

    it("can't tell an unknown model's vendor", () => {
      expect(vendorOfModel("")).toBeUndefined();
      expect(vendorOfModel("gaudi2")).toBeUndefined();
    });
  });

  describe(providerFits.name, () => {
    it("fits anything when no GPU is asked for", () => {
      expect(providerFits(provider({ free: 0 }), request({ serviceModels: [["a100"]], units: 0 }))).toBe(true);
    });

    it("fits a request for its model, or for any model, within its free GPUs", () => {
      expect(providerFits(provider({ gpuModel: "H100", free: 4 }), request({ serviceModels: [["h100"]], units: 4 }))).toBe(true);
      expect(providerFits(provider({ gpuModel: "H100", free: 4 }), request({ serviceModels: [[]], units: 2 }))).toBe(true);
      expect(providerFits(provider({ gpuModel: "H100", free: 4 }), request({ serviceModels: [["a100", "h100"]], units: 2 }))).toBe(true);
    });

    it("doesn't fit another model or more GPUs than are free", () => {
      expect(providerFits(provider({ gpuModel: "H100", free: 4 }), request({ serviceModels: [["a100"]], units: 1 }))).toBe(false);
      expect(providerFits(provider({ gpuModel: "H100", free: 4 }), request({ serviceModels: [["h100"]], units: 5 }))).toBe(false);
    });

    it("fits a service that asks only for a vendor when the reserved model is that vendor's", () => {
      expect(providerFits(provider({ gpuModel: "H100", free: 4 }), request({ serviceModels: [[]], serviceVendors: [["nvidia"]], units: 2 }))).toBe(true);
      expect(providerFits(provider({ gpuModel: "MI300X", free: 4 }), request({ serviceModels: [[]], serviceVendors: [["NVIDIA"]], units: 2 }))).toBe(false);
      expect(providerFits(provider({ gpuModel: "MI300X", free: 4 }), request({ serviceModels: [[]], serviceVendors: [["amd"]], units: 2 }))).toBe(true);
      expect(providerFits(provider({ gpuModel: "Gaudi2", free: 4 }), request({ serviceModels: [[]], serviceVendors: [["nvidia"]], units: 2 }))).toBe(false);
    });

    it("keeps a named model exact even when the service also accepts a vendor", () => {
      expect(providerFits(provider({ gpuModel: "A100", free: 4 }), request({ serviceModels: [["h100"]], serviceVendors: [[]], units: 2 }))).toBe(false);
      expect(providerFits(provider({ gpuModel: "A100", free: 4 }), request({ serviceModels: [["h100"]], serviceVendors: [["nvidia"]], units: 2 }))).toBe(true);
    });

    it("doesn't fit when one GPU service asks for a model it doesn't hold", () => {
      expect(providerFits(provider({ gpuModel: "H100", free: 8 }), request({ serviceModels: [["h100"], ["a100"]], units: 2 }))).toBe(false);
      expect(providerFits(provider({ gpuModel: "H100", free: 8 }), request({ serviceModels: [["h100"], []], units: 2 }))).toBe(true);
    });
  });

  describe(templateFit.name, () => {
    const capacity = [provider({ gpuModel: "H100", reserved: 16, free: 16 }), provider({ gpuModel: "A100", reserved: 2, free: 2 })];

    it("says nothing about a template whose hardware is unknown", () => {
      expect(templateFit(undefined, capacity)).toBeNull();
    });

    it("says a template without GPUs runs anywhere", () => {
      expect(templateFit({ cpu: 4, memoryBytes: 1, storageBytes: 1 }, capacity)).toEqual({
        tone: "fits",
        label: "No GPU needed · runs on any of your providers"
      });
      expect(templateFit(hardware({ units: 0, models: [] }), capacity)).toEqual({ tone: "fits", label: "No GPU needed · runs on any of your providers" });
    });

    it("says a template fits when a reserved model has enough free GPUs", () => {
      expect(templateFit(hardware({ units: 2, models: ["a100"] }), capacity)).toEqual({ tone: "fits", label: "Fits your reservation · 2 A100 free" });
    });

    it("asks to change the GPU when the template's own model isn't held, without promising another runs it", () => {
      expect(templateFit(hardware({ units: 4, models: ["a100"] }), capacity)).toEqual({
        tone: "substitute",
        label: "Made for A100 · change the GPU in the next step to use your reservation"
      });
    });

    it("fits a template that asks for any model of a vendor on a reserved model of that vendor", () => {
      expect(templateFit(hardware({ units: 4, models: ["nvidia"] }), capacity)).toEqual({ tone: "fits", label: "Fits your reservation · 16 H100 free" });
    });

    it("doesn't fit a template that asks for any model of another vendor", () => {
      expect(templateFit(hardware({ units: 4, models: ["amd"] }), capacity)).toEqual({
        tone: "substitute",
        label: "Made for AMD · change the GPU in the next step to use your reservation"
      });
    });

    it("claims no fit for a template that lists several models, since it can't tell which service needs which", () => {
      expect(templateFit(hardware({ units: 2, models: ["h100", "a100"] }), capacity)).toEqual({
        tone: "unknown",
        label: "Asks for H100 / A100 · check the fit in the next step"
      });
    });

    it("fits each provider on its own, never adding up the free GPUs of two", () => {
      const twoProviders = [provider({ gpuModel: "H100", free: 12 }), provider({ gpuModel: "H100", free: 12 })];

      expect(templateFit(hardware({ units: 24, models: ["h100"] }), twoProviders)).toEqual({
        tone: "short",
        label: "Needs 24 GPUs · more than your reservation has free"
      });
    });

    it("says when no reserved model has enough free GPUs", () => {
      expect(templateFit(hardware({ units: 32, models: [] }), capacity)).toEqual({
        tone: "short",
        label: "Needs 32 GPUs · more than your reservation has free"
      });
    });
  });

  function provider(overrides: Partial<ReservedProvider>): ReservedProvider {
    return { reservationId: "r1", address: "akash1a", gpuModel: "H100", reserved: 8, free: 8, features: [], ...overrides };
  }

  function request(input: { serviceModels: string[][]; serviceVendors?: string[][]; units: number }) {
    return { models: input.serviceModels.flat(), serviceVendors: input.serviceModels.map(() => []), ...input };
  }

  function hardware(gpu: { units: number; models: string[] }) {
    return { cpu: 4, memoryBytes: 1, storageBytes: 1, gpu };
  }
});
