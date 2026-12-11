import type { SDLInput } from "@akashnetwork/chain-sdk";
import { type GroupSpec, MsgCreateDeployment } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { describe, expect, it } from "vitest";

import {
  bidOffersGpu,
  extractRequestedGpusFromGroupSpecs,
  extractRequestedGpusFromSdl,
  findBlockedGpus,
  formatGpuLabel,
  groupSpecsRequestGpu,
  sdlRequestsGpu,
  toBlockedGpuSet
} from "./blocked-gpu";

import { createBid } from "@test/seeders/bid.seeder";

describe("blocked-gpu helpers", () => {
  describe("extractRequestedGpusFromSdl", () => {
    it("returns empty when SDL has no compute profiles", () => {
      expect(extractRequestedGpusFromSdl(null)).toEqual([]);
      expect(extractRequestedGpusFromSdl(undefined)).toEqual([]);
      expect(extractRequestedGpusFromSdl({ profiles: {} } as unknown as SDLInput)).toEqual([]);
    });

    it("returns empty when no compute profile has a gpu block", () => {
      expect(extractRequestedGpusFromSdl(buildSdl({}))).toEqual([]);
    });

    it("returns each requested vendor/model from a single profile", () => {
      const sdl = buildSdl({ gpu: { web: [{ vendor: "nvidia", models: [{ model: "h100" }, { model: "a100", ram: "80Gi" }] }] } });

      expect(extractRequestedGpusFromSdl(sdl)).toEqual([
        { vendor: "nvidia", model: "h100" },
        { vendor: "nvidia", model: "a100" }
      ]);
    });

    it("aggregates across multiple compute profiles and vendors", () => {
      const sdl = buildSdl({
        gpu: {
          web: [{ vendor: "nvidia", models: [{ model: "h100" }] }],
          worker: [{ vendor: "amd", models: [{ model: "mi300x" }] }]
        }
      });

      expect(extractRequestedGpusFromSdl(sdl)).toEqual([
        { vendor: "nvidia", model: "h100" },
        { vendor: "amd", model: "mi300x" }
      ]);
    });

    it("lowercases vendor and model", () => {
      const sdl = buildSdl({ gpu: { web: [{ vendor: "NVIDIA", models: [{ model: "H100" }] }] } });

      expect(extractRequestedGpusFromSdl(sdl)).toEqual([{ vendor: "nvidia", model: "h100" }]);
    });

    it("skips entries without a model", () => {
      const sdl = buildSdl({ gpu: { web: [{ vendor: "nvidia", models: [{}, { model: "h100" }] as unknown as { model: string }[] }] } });

      expect(extractRequestedGpusFromSdl(sdl)).toEqual([{ vendor: "nvidia", model: "h100" }]);
    });
  });

  describe("extractRequestedGpusFromGroupSpecs", () => {
    it("returns empty when groups is missing or empty", () => {
      expect(extractRequestedGpusFromGroupSpecs(null)).toEqual([]);
      expect(extractRequestedGpusFromGroupSpecs([])).toEqual([]);
    });

    it("parses vendor/model from on-chain attribute keys", () => {
      const groups = buildGroupSpecs([
        [{ key: "vendor/nvidia/model/h100", value: "true" }],
        [{ key: "vendor/nvidia/model/a100/ram/80Gi/interface/sxm", value: "true" }]
      ]);

      expect(extractRequestedGpusFromGroupSpecs(groups)).toEqual([
        { vendor: "nvidia", model: "h100" },
        { vendor: "nvidia", model: "a100" }
      ]);
    });

    it("ignores attributes where value !== 'true'", () => {
      const groups = buildGroupSpecs([[{ key: "vendor/nvidia/model/h100", value: "false" }]]);
      expect(extractRequestedGpusFromGroupSpecs(groups)).toEqual([]);
    });

    it("ignores keys missing vendor or model", () => {
      const groups = buildGroupSpecs([
        [
          { key: "model/h100", value: "true" },
          { key: "vendor/nvidia", value: "true" }
        ]
      ]);
      expect(extractRequestedGpusFromGroupSpecs(groups)).toEqual([]);
    });
  });

  describe("formatGpuLabel", () => {
    it("capitalizes vendor and uppercases model", () => {
      expect(formatGpuLabel({ vendor: "nvidia", model: "h100" })).toBe("Nvidia H100");
    });

    it("uppercases multi-character models", () => {
      expect(formatGpuLabel({ vendor: "nvidia", model: "pro6000se" })).toBe("Nvidia PRO6000SE");
    });

    it("handles numeric-only models", () => {
      expect(formatGpuLabel({ vendor: "nvidia", model: "4090" })).toBe("Nvidia 4090");
    });
  });

  describe("findBlockedGpus", () => {
    it("returns empty when blocked set is empty", () => {
      expect(findBlockedGpus([{ vendor: "nvidia", model: "h100" }], toBlockedGpuSet([]))).toEqual([]);
    });

    it("returns empty when requested list is empty", () => {
      expect(findBlockedGpus([], toBlockedGpuSet(["nvidia/h100"]))).toEqual([]);
    });

    it("matches case-insensitively on vendor/model", () => {
      expect(findBlockedGpus([{ vendor: "nvidia", model: "h100" }], toBlockedGpuSet(["NVIDIA/H100"]))).toEqual([{ vendor: "nvidia", model: "h100" }]);
    });

    it("returns only the intersection", () => {
      const requested = [
        { vendor: "nvidia", model: "h100" },
        { vendor: "nvidia", model: "rtx-4090" }
      ];

      expect(findBlockedGpus(requested, toBlockedGpuSet(["nvidia/h100", "nvidia/h200"]))).toEqual([{ vendor: "nvidia", model: "h100" }]);
    });
  });

  describe("sdlRequestsGpu", () => {
    it("is true when a compute profile asks for at least one GPU, with or without a model", () => {
      expect(sdlRequestsGpu(buildSdl({ gpu: { web: [{ vendor: "nvidia", models: [] }] } }))).toBe(true);
    });

    it("is true when only one of several compute profiles asks for a GPU", () => {
      const sdl = buildSdl({ gpu: { web: [{ vendor: "nvidia", models: [] }] } });
      sdl.profiles.compute.worker = {
        resources: { cpu: { units: 1 }, memory: { size: "512Mi" }, storage: { size: "1Gi" } }
      } as SDLInput["profiles"]["compute"][string];

      expect(sdlRequestsGpu(sdl)).toBe(true);
    });

    it("is false when no compute profile asks for a GPU", () => {
      expect(sdlRequestsGpu(buildSdl({}))).toBe(false);
      expect(sdlRequestsGpu(null)).toBe(false);
    });

    it("is false when the GPU block asks for zero units", () => {
      const sdl = buildSdl({ gpu: { web: [{ vendor: "nvidia", models: [] }] } });
      sdl.profiles.compute.web.resources.gpu = { units: 0 } as SDLInput["profiles"]["compute"][string]["resources"]["gpu"];

      expect(sdlRequestsGpu(sdl)).toBe(false);
    });

    it("is true when the GPU block asks for units as a string", () => {
      const sdl = buildSdl({ gpu: { web: [{ vendor: "nvidia", models: [] }] } });
      sdl.profiles.compute.web.resources.gpu = { units: "2" } as unknown as SDLInput["profiles"]["compute"][string]["resources"]["gpu"];

      expect(sdlRequestsGpu(sdl)).toBe(true);
    });

    it("leaves GPU units that are neither a number nor a string to schema validation instead of throwing", () => {
      const sdl = buildSdl({ gpu: { web: [{ vendor: "nvidia", models: [] }] } });
      sdl.profiles.compute.web.resources.gpu = { units: { toString: 1 } } as unknown as SDLInput["profiles"]["compute"][string]["resources"]["gpu"];

      expect(sdlRequestsGpu(sdl)).toBe(false);
    });

    it("is false when the SDL has no usable compute profiles", () => {
      expect(sdlRequestsGpu({} as SDLInput)).toBe(false);
      expect(sdlRequestsGpu({ profiles: { compute: null } } as unknown as SDLInput)).toBe(false);
      expect(sdlRequestsGpu({ profiles: { compute: { web: null, worker: {} } } } as unknown as SDLInput)).toBe(false);
    });
  });

  describe("groupSpecsRequestGpu", () => {
    it("is true when a resource unit asks for at least one GPU", () => {
      expect(groupSpecsRequestGpu(buildGroupSpecsWithGpuUnits(1))).toBe(true);
    });

    it("is true when only one of several resource units asks for a GPU", () => {
      expect(groupSpecsRequestGpu(buildGroupSpecsWithGpuUnits(0, 1))).toBe(true);
    });

    it("is false when every resource unit asks for zero GPUs", () => {
      expect(groupSpecsRequestGpu(buildGroupSpecsWithGpuUnits(0))).toBe(false);
      expect(groupSpecsRequestGpu(undefined)).toBe(false);
    });

    it("is false when a resource unit carries no GPU block", () => {
      const groups = [{ name: "test", resources: [{ count: 1 }, { resource: { id: 1 } }, { resource: { id: 2, gpu: {} } }] }] as unknown as GroupSpec[];

      expect(groupSpecsRequestGpu(groups)).toBe(false);
    });
  });

  describe("bidOffersGpu", () => {
    it("is true when the bid offers at least one GPU", () => {
      const bid = createBid();
      bid.bid.resources_offer[0].resources.gpu.units.val = "2";

      expect(bidOffersGpu(bid)).toBe(true);
    });

    it("is true when only one of several offers carries a GPU", () => {
      const bid = createBid();
      const gpuOffer = structuredClone(bid.bid.resources_offer[0]);
      gpuOffer.resources.gpu.units.val = "1";
      bid.bid.resources_offer.push(gpuOffer);

      expect(bidOffersGpu(bid)).toBe(true);
    });

    it("is false when the bid offers no GPU", () => {
      expect(bidOffersGpu(createBid())).toBe(false);
    });
  });
});

type GpuEntry = { vendor: string; models: { model?: string; ram?: string }[] };

function buildSdl(input: { gpu?: Record<string, GpuEntry[]> }): SDLInput {
  const compute: SDLInput["profiles"]["compute"] = {};
  for (const [profileName, vendors] of Object.entries(input.gpu ?? {})) {
    const vendorMap: Record<string, { model?: string; ram?: string }[]> = {};
    for (const v of vendors) {
      vendorMap[v.vendor] = v.models;
    }
    compute[profileName] = {
      resources: {
        cpu: { units: 1 },
        memory: { size: "512Mi" },
        storage: { size: "1Gi" },
        gpu: { units: 1, attributes: { vendor: vendorMap } }
      }
    } as SDLInput["profiles"]["compute"][string];
  }
  if (Object.keys(compute).length === 0) {
    compute["web"] = {
      resources: {
        cpu: { units: 1 },
        memory: { size: "512Mi" },
        storage: { size: "1Gi" }
      }
    } as SDLInput["profiles"]["compute"][string];
  }

  return {
    version: "2.0",
    profiles: { compute, placement: {} },
    deployment: {},
    services: {}
  } as SDLInput;
}

function buildGroupSpecs(resourceAttrs: { key: string; value: string }[][]): GroupSpec[] {
  return [
    {
      name: "test",
      requirements: undefined,
      resources: resourceAttrs.map(attrs => ({
        resource: {
          id: 1,
          cpu: undefined,
          memory: undefined,
          storage: [],
          gpu: { units: { val: "1" }, attributes: attrs },
          endpoints: []
        },
        count: 1,
        price: undefined
      }))
    } as unknown as GroupSpec
  ];
}

function buildGroupSpecsWithGpuUnits(...unitsPerResource: number[]): GroupSpec[] {
  return MsgCreateDeployment.fromPartial({
    groups: [
      {
        name: "test",
        resources: unitsPerResource.map((units, index) => ({ resource: { id: index + 1, gpu: { units: { val: BigInt(units) } } }, count: 1 }))
      }
    ]
  }).groups;
}
