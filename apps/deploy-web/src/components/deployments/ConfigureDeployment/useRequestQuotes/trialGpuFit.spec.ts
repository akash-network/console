import { describe, expect, it } from "bun:test";

import type { ServiceType } from "@src/types";
import type { GpuVendor } from "@src/types/gpu";
import { defaultService } from "@src/utils/sdl/data";
import { describeTrialGpuBlocks, listFreeTrialGpus, moveServicesToTrialGpus, nameTrialGpu, summarizeTrialGpuBlocks } from "./trialGpuFit";

const BLOCKED = ["nvidia/h100", "nvidia/a100"];

const V100 = { vendor: "nvidia", model: "v100", freeUnits: 66 };

const CATALOG: GpuVendor[] = [{ name: "nvidia", models: [{ name: "rtx3060ti", displayName: "RTX 3060 Ti", memory: [], interface: [] }] }];

describe("trialGpuFit", () => {
  describe(listFreeTrialGpus.name, () => {
    it("lists the GPUs with free units, most free first", () => {
      const availability = [
        { vendor: "nvidia", model: "p4", freeUnits: 2 },
        { vendor: "nvidia", model: "t4", freeUnits: 0 },
        { vendor: "nvidia", model: "v100", freeUnits: 66 },
        { vendor: "nvidia", model: "rtx3060ti", freeUnits: 12 }
      ];

      expect(listFreeTrialGpus(availability, BLOCKED)?.map(gpu => gpu.model)).toEqual(["v100", "rtx3060ti", "p4"]);
    });

    it("leaves out a GPU the trial blocks, even when it has the most free units", () => {
      const availability = [
        { vendor: "nvidia", model: "h100", freeUnits: 90 },
        { vendor: "nvidia", model: "v100", freeUnits: 66 },
        { vendor: "amd", model: "h100", freeUnits: 3 }
      ];

      expect(listFreeTrialGpus(availability, BLOCKED)?.map(gpu => `${gpu.vendor}/${gpu.model}`)).toEqual(["nvidia/v100", "amd/h100"]);
    });

    it("orders GPUs with the same free units by vendor, then by model", () => {
      const availability = [
        { vendor: "nvidia", model: "p40", freeUnits: 1 },
        { vendor: "nvidia", model: "m4000", freeUnits: 1 },
        { vendor: "amd", model: "rx7900", freeUnits: 1 }
      ];

      expect(listFreeTrialGpus(availability, BLOCKED)?.map(gpu => `${gpu.vendor}/${gpu.model}`)).toEqual(["amd/rx7900", "nvidia/m4000", "nvidia/p40"]);
    });

    it("leaves the availability it was given in its own order", () => {
      const availability = [
        { vendor: "nvidia", model: "p4", freeUnits: 2 },
        { vendor: "nvidia", model: "v100", freeUnits: 66 }
      ];

      listFreeTrialGpus(availability, BLOCKED);

      expect(availability.map(gpu => gpu.model)).toEqual(["p4", "v100"]);
    });

    it("answers nothing while availability is unknown", () => {
      expect(listFreeTrialGpus(undefined, BLOCKED)).toBeUndefined();
    });
  });

  describe(nameTrialGpu.name, () => {
    it("uses the catalog's display name for the model", () => {
      expect(nameTrialGpu({ vendor: "nvidia", model: "rtx3060ti", freeUnits: 12 }, CATALOG)).toBe("RTX 3060 Ti");
    });

    it("falls back to the upper-cased model the catalog doesn't list", () => {
      expect(nameTrialGpu(V100, CATALOG)).toBe("V100");
      expect(nameTrialGpu(V100, undefined)).toBe("V100");
    });
  });

  describe(moveServicesToTrialGpus.name, () => {
    it("keeps only the GPU models the trial allows", () => {
      const services = [
        buildService({
          gpuModels: [
            { vendor: "nvidia", name: "h100", memory: "80Gi" },
            { vendor: "nvidia", name: "t4" }
          ]
        })
      ];

      expect(moveServicesToTrialGpus(services, undefined, BLOCKED)?.[0].profile.gpuModels).toEqual([{ vendor: "nvidia", name: "t4" }]);
      expect(moveServicesToTrialGpus(services, V100, BLOCKED)?.[0].profile.gpuModels).toEqual([{ vendor: "nvidia", name: "t4" }]);
    });

    it("leaves services without a blocked GPU model untouched", () => {
      const services = [
        buildService({ gpuModels: [{ vendor: "nvidia", name: "t4" }] }),
        buildService({ hasGpu: false, gpuModels: [{ vendor: "nvidia", name: "h100" }] })
      ];

      const fitted = moveServicesToTrialGpus(services, V100, BLOCKED);

      expect(fitted?.[0]).toBe(services[0]);
      expect(fitted?.[1]).toBe(services[1]);
    });

    it("switches a service asking only for blocked GPU models to the switch target, dropping what the blocked model pinned", () => {
      const services = [
        buildService({ gpuModels: [{ vendor: "nvidia", name: "t4" }] }),
        buildService({
          gpuModels: [
            { vendor: "nvidia", name: "h100", memory: "80Gi", interface: "sxm" },
            { vendor: "nvidia", name: "a100" }
          ]
        })
      ];

      const fitted = moveServicesToTrialGpus(services, V100, BLOCKED);

      expect(fitted?.[0]).toBe(services[0]);
      expect(fitted?.[1].profile.gpuModels).toEqual([{ vendor: "nvidia", name: "v100", memory: "", interface: "" }]);
    });

    it("switches a service accepting any model of a vendor with blocked models", () => {
      const services = [buildService({ gpuModels: [{ vendor: "nvidia", name: "" }] })];

      expect(moveServicesToTrialGpus(services, { vendor: "amd", model: "rx7900", freeUnits: 3 }, BLOCKED)?.[0].profile.gpuModels).toEqual([
        { vendor: "amd", name: "rx7900", memory: "", interface: "" }
      ]);
    });

    it("returns undefined when a service would have no GPU model left and there is no switch target", () => {
      const services = [buildService({ gpuModels: [{ vendor: "nvidia", name: "t4" }] }), buildService({ gpuModels: [{ vendor: "nvidia", name: "h100" }] })];

      expect(moveServicesToTrialGpus(services, undefined, BLOCKED)).toBeUndefined();
    });

    it("treats any model of a vendor with blocked models as blocked", () => {
      const services = [buildService({ gpuModels: [{ vendor: "nvidia", name: "" }] })];

      expect(moveServicesToTrialGpus(services, undefined, BLOCKED)).toBeUndefined();
    });

    it("changes nothing when the trial blocks no GPU model", () => {
      const services = [buildService({ gpuModels: [{ vendor: "nvidia", name: "h100" }] })];

      expect(moveServicesToTrialGpus(services, undefined, [])?.[0]).toBe(services[0]);
    });
  });

  describe(summarizeTrialGpuBlocks.name, () => {
    it("lists each excluded model once and asks for a switch when a service accepts nothing else", () => {
      const services = [
        buildService({
          gpuModels: [
            { vendor: "nvidia", name: "H100", interface: "sxm" },
            { vendor: "nvidia", name: "h100", interface: "pcie" },
            { vendor: "nvidia", name: "" }
          ]
        }),
        buildService({ gpuModels: [{ vendor: "nvidia", name: "t4" }] })
      ];

      expect(summarizeTrialGpuBlocks(services, BLOCKED)).toEqual({ excludedModels: ["nvidia/h100", "nvidia/any"], needsSwitch: true });
    });

    it("asks for no switch when every blocked service also accepts an allowed model", () => {
      const services = [
        buildService({
          gpuModels: [
            { vendor: "nvidia", name: "a100" },
            { vendor: "nvidia", name: "t4" }
          ]
        })
      ];

      expect(summarizeTrialGpuBlocks(services, BLOCKED)).toEqual({ excludedModels: ["nvidia/a100"], needsSwitch: false });
    });

    it("finds nothing excluded in services the trial allows", () => {
      const services = [
        buildService({ gpuModels: [{ vendor: "nvidia", name: "t4" }] }),
        buildService({ hasGpu: false, gpuModels: [{ vendor: "nvidia", name: "h100" }] })
      ];

      expect(summarizeTrialGpuBlocks(services, BLOCKED)).toEqual({ excludedModels: [], needsSwitch: false });
    });
  });

  describe(describeTrialGpuBlocks.name, () => {
    it("asks to remove the one blocked model a service also accepts, then names the GPUs the trial covers", () => {
      const services = [
        buildService({
          title: "llm",
          gpuModels: [
            { vendor: "nvidia", name: "h100", interface: "sxm" },
            { vendor: "nvidia", name: "h100", interface: "pcie" },
            { vendor: "nvidia", name: "t4" }
          ]
        })
      ];

      expect(describeTrialGpuBlocks(services, ["V100", "RTX 3060 Ti", "P4"], BLOCKED)).toEqual([
        `Service "llm" also accepts NVIDIA H100, which the free trial doesn't allow. Remove it from its GPU models.`,
        "Free trial GPUs with free capacity right now: V100, RTX 3060 Ti, and P4."
      ]);
    });

    it("asks to remove every blocked model a service also accepts", () => {
      const services = [
        buildService({
          title: "llm",
          gpuModels: [
            { vendor: "nvidia", name: "h100" },
            { vendor: "nvidia", name: "" },
            { vendor: "nvidia", name: "t4" }
          ]
        })
      ];

      expect(describeTrialGpuBlocks(services, ["V100"], BLOCKED)[0]).toBe(
        `Service "llm" also accepts NVIDIA H100 and any NVIDIA GPU, which the free trial doesn't allow. Remove them from its GPU models.`
      );
    });

    it("explains every service the trial blocks for its GPU, skipping the rest", () => {
      const services = [
        buildService({ title: "web", gpuModels: [{ vendor: "nvidia", name: "t4" }] }),
        buildService({ title: "cpu", hasGpu: false, gpuModels: [{ vendor: "nvidia", name: "h100" }] }),
        buildService({ title: "llm", gpuModels: [{ vendor: "nvidia", name: "a100" }] })
      ];

      expect(describeTrialGpuBlocks(services, ["V100"], BLOCKED)).toEqual([
        `Service "llm" asks for NVIDIA A100, which the free trial doesn't allow.`,
        "Free trial GPUs with free capacity right now: V100."
      ]);
    });

    it("names the five GPUs with the most free capacity and counts the rest", () => {
      const services = [buildService({ gpuModels: [{ vendor: "nvidia", name: "h100" }] })];

      expect(describeTrialGpuBlocks(services, ["V100", "RTX 3060 Ti", "RTX 4000 Ada", "P4", "M4000", "P40", "RTX 3060"], BLOCKED)[1]).toBe(
        "Free trial GPUs with free capacity right now: V100, RTX 3060 Ti, RTX 4000 Ada, P4, M4000, and 2 more."
      );
      expect(describeTrialGpuBlocks(services, ["V100", "RTX 3060 Ti", "RTX 4000 Ada", "P4", "M4000"], BLOCKED)[1]).toBe(
        "Free trial GPUs with free capacity right now: V100, RTX 3060 Ti, RTX 4000 Ada, P4, and M4000."
      );
    });

    it("says so when no GPU the trial covers has free capacity", () => {
      const services = [buildService({ gpuModels: [{ vendor: "nvidia", name: "h100" }] })];

      expect(describeTrialGpuBlocks(services, [], BLOCKED)[1]).toBe(
        "No GPU your free trial covers has free capacity right now. Try again later, or add credits."
      );
    });

    it("says so when the GPUs the trial covers can't be checked", () => {
      const services = [buildService({ gpuModels: [{ vendor: "nvidia", name: "h100" }] })];

      expect(describeTrialGpuBlocks(services, undefined, BLOCKED)[1]).toBe(
        "Couldn't check which GPUs your free trial covers right now. Choose another GPU model, or add credits."
      );
    });

    it("blocks nothing when the trial blocks no GPU model", () => {
      const services = [buildService({ gpuModels: [{ vendor: "nvidia", name: "" }] })];

      expect(describeTrialGpuBlocks(services, ["V100"], [])).toEqual([]);
    });
  });

  function buildService(input: { title?: string; hasGpu?: boolean; gpuModels: NonNullable<ServiceType["profile"]["gpuModels"]> }): ServiceType {
    const service = defaultService("placement-1", { title: input.title ?? "service-1" });
    return { ...service, profile: { ...service.profile, hasGpu: input.hasGpu ?? true, gpuModels: input.gpuModels } };
  }
});
