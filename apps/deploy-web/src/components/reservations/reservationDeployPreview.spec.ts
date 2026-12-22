import { describe, expect, it } from "vitest";

import type { ReservedProvider } from "./reservationDeployPreview";
import {
  capacityByModel,
  isSameModel,
  mockReservedProviders,
  PROVIDER_FEATURES,
  providerFeatures,
  providerFits,
  templateFit
} from "./reservationDeployPreview";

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

  describe(capacityByModel.name, () => {
    it("adds up reserved and free GPUs per model", () => {
      expect(
        capacityByModel([
          provider({ gpuModel: "H100", reserved: 8, free: 6 }),
          provider({ gpuModel: "A100", reserved: 2, free: 2 }),
          provider({ gpuModel: "H100", reserved: 4, free: 3 })
        ])
      ).toEqual([
        { gpuModel: "H100", reserved: 12, free: 9 },
        { gpuModel: "A100", reserved: 2, free: 2 }
      ]);
    });
  });

  describe(isSameModel.name, () => {
    it("matches models ignoring case, spaces and suffixes on either side", () => {
      expect(isSameModel("H100 SXM", "h100")).toBe(true);
      expect(isSameModel("h100", "H-100 SXM")).toBe(true);
      expect(isSameModel("A100", "h100")).toBe(false);
    });
  });

  describe(providerFits.name, () => {
    it("fits anything when no GPU is asked for", () => {
      expect(providerFits(provider({ free: 0 }), { models: ["a100"], units: 0 })).toBe(true);
    });

    it("fits a request for its model, or for any model, within its free GPUs", () => {
      expect(providerFits(provider({ gpuModel: "H100", free: 4 }), { models: ["h100"], units: 4 })).toBe(true);
      expect(providerFits(provider({ gpuModel: "H100", free: 4 }), { models: [], units: 2 })).toBe(true);
    });

    it("doesn't fit another model or more GPUs than are free", () => {
      expect(providerFits(provider({ gpuModel: "H100", free: 4 }), { models: ["a100"], units: 1 })).toBe(false);
      expect(providerFits(provider({ gpuModel: "H100", free: 4 }), { models: ["h100"], units: 5 })).toBe(false);
    });
  });

  describe(templateFit.name, () => {
    const capacity = [
      { gpuModel: "H100", reserved: 16, free: 16 },
      { gpuModel: "A100", reserved: 2, free: 2 }
    ];

    it("says a template without GPUs runs anywhere", () => {
      expect(templateFit(undefined, capacity)).toEqual({ tone: "fits", label: "No GPU needed · runs on any of your providers" });
      expect(templateFit(hardware({ units: 0, models: [] }), capacity)).toEqual({ tone: "fits", label: "No GPU needed · runs on any of your providers" });
    });

    it("says a template fits when a reserved model has enough free GPUs", () => {
      expect(templateFit(hardware({ units: 2, models: ["a100"] }), capacity)).toEqual({ tone: "fits", label: "Fits your reservation · 2 A100 free" });
    });

    it("offers another reserved model when the template's own isn't held", () => {
      expect(templateFit(hardware({ units: 4, models: ["a100"] }), capacity)).toEqual({
        tone: "substitute",
        label: "Made for A100 · runs on your H100 instead"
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

  function hardware(gpu: { units: number; models: string[] }) {
    return { cpu: 4, memoryBytes: 1, storageBytes: 1, gpu };
  }
});
