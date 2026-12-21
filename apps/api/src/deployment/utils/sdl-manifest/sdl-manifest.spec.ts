import type { GenerateManifestResult, Manifest, SDLInput } from "@akashnetwork/chain-sdk";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import { findMissingGlobalExposure, findRepeatedGpuAttribute, generateManifestReportingBuildFailures } from "./sdl-manifest";

type BuiltManifest = Extract<GenerateManifestResult, { ok: true }>["value"];
type ManifestGroup = Manifest[number];
type ManifestService = ManifestGroup["services"][number];
type ManifestExpose = ManifestService["expose"][number];
type BuiltGroupSpec = BuiltManifest["groupSpecs"][number];
type BuiltResourceUnit = BuiltGroupSpec["resources"][number];

describe(generateManifestReportingBuildFailures.name, () => {
  it("returns the generator's own validation errors untouched", () => {
    const result: GenerateManifestResult = { ok: false, value: [] };
    const generate = vi.fn().mockReturnValue(result);

    expect(generateManifestReportingBuildFailures(mock<SDLInput>(), generate)).toBe(result);
  });

  it("returns every part of the manifest the generator built", () => {
    const built: BuiltManifest = {
      groups: [mock<BuiltManifest["groups"][number]>()],
      groupSpecs: [mock<BuiltManifest["groupSpecs"][number]>()],
      reclamation: mock<NonNullable<BuiltManifest["reclamation"]>>()
    };
    const generate = vi.fn().mockReturnValue({ ok: true, value: built });

    expect(generateManifestReportingBuildFailures(mock<SDLInput>(), generate)).toEqual({ ok: true, value: built });
  });

  it("reports a size the generator refuses as a validation error naming the value", () => {
    const generate = vi.fn().mockImplementation(() => {
      throw new Error("Invalid size string: 1073741824");
    });

    expect(generateManifestReportingBuildFailures(mock<SDLInput>(), generate)).toEqual({
      ok: false,
      value: [
        {
          schemaPath: "",
          instancePath: "/profiles/compute",
          keyword: "size",
          params: {},
          message: 'memory or storage size "1073741824" must be a number with a unit, such as 512Mi or 1Gi'
        }
      ]
    });
  });

  it("reports any other error the generator throws in the generator's own words", () => {
    const generate = vi.fn().mockImplementation(() => {
      throw new RangeError("The number 1.5 cannot be converted to a BigInt because it is not an integer");
    });

    expect(generateManifestReportingBuildFailures(mock<SDLInput>(), generate)).toEqual({
      ok: false,
      value: [
        {
          schemaPath: "",
          instancePath: "",
          keyword: "manifest",
          params: {},
          message: "The number 1.5 cannot be converted to a BigInt because it is not an integer"
        }
      ]
    });
  });

  it("reports an error the generator throws only once the manifest groups are read", () => {
    const generate = vi.fn().mockReturnValue({
      ok: true,
      value: {
        groupSpecs: [],
        get groups() {
          throw new TypeError("Cannot read properties of undefined (reading 'credentials')");
        }
      }
    });

    expect(generateManifestReportingBuildFailures(mock<SDLInput>(), generate)).toEqual({
      ok: false,
      value: [
        {
          schemaPath: "",
          instancePath: "",
          keyword: "manifest",
          params: {},
          message: "Cannot read properties of undefined (reading 'credentials')"
        }
      ]
    });
  });

  it("rethrows a thrown value that is not an error", () => {
    const thrown = { reason: "not an error" };
    const generate = vi.fn().mockImplementation(() => {
      throw thrown;
    });

    expect(() => generateManifestReportingBuildFailures(mock<SDLInput>(), generate)).toThrow(expect.objectContaining({ reason: "not an error" }));
  });
});

describe(findMissingGlobalExposure.name, () => {
  it("finds nothing missing when any port of any service in any group is exposed globally", () => {
    const manifest = [groupExposing([false]), groupExposing([false], [false, true])];

    expect(findMissingGlobalExposure(manifest)).toBeUndefined();
  });

  it("reports a manifest whose every port is exposed only inside the deployment", () => {
    const manifest = [groupExposing([false]), groupExposing([false, false], [])];

    expect(findMissingGlobalExposure(manifest)).toEqual({
      schemaPath: "",
      instancePath: "/services",
      keyword: "expose",
      params: {},
      message: "at least one service must expose a port with `global: true`, because providers refuse a deployment that exposes none"
    });
  });

  function groupExposing(...services: boolean[][]): ManifestGroup {
    return mock<ManifestGroup>({
      services: services.map(globals => mock<ManifestService>({ expose: globals.map(global => mock<ManifestExpose>({ global })) }))
    });
  }
});

describe(findRepeatedGpuAttribute.name, () => {
  it("finds nothing repeated when every resource lists each gpu key once, even a key another resource lists too", () => {
    const groupSpecs = [
      groupWithGpuKeys("first", ["vendor/nvidia/model/rtx5090", "vendor/nvidia/model/rtx5090/ram/32Gi"], ["vendor/nvidia/model/rtx5090"]),
      groupWithGpuKeys("second", ["vendor/nvidia/model/rtx5090"])
    ];

    expect(findRepeatedGpuAttribute(groupSpecs)).toBeUndefined();
  });

  it("finds nothing repeated in resources that ask for no gpu", () => {
    const groupSpecs = [
      mock<BuiltGroupSpec>({
        name: "web",
        resources: [mock<BuiltResourceUnit>({ resource: { gpu: undefined } }), mock<BuiltResourceUnit>({ resource: undefined })]
      })
    ];

    expect(findRepeatedGpuAttribute(groupSpecs)).toBeUndefined();
  });

  it("reports the first gpu key a resource lists twice, naming its group", () => {
    const groupSpecs = [
      groupWithGpuKeys("first", ["vendor/nvidia/model/rtx4090"]),
      groupWithGpuKeys("second", ["vendor/nvidia/model/rtx4090"], ["vendor/nvidia/model/rtx3090", "vendor/nvidia/model/rtx5090", "vendor/nvidia/model/rtx5090"])
    ];

    expect(findRepeatedGpuAttribute(groupSpecs)).toEqual({
      schemaPath: "",
      instancePath: "/profiles/compute",
      keyword: "gpu",
      params: { attribute: "vendor/nvidia/model/rtx5090" },
      message: 'GPU "vendor/nvidia/model/rtx5090" is listed more than once for the same service in group "second"; list each GPU model once'
    });
  });

  function groupWithGpuKeys(name: string, ...resourceKeys: string[][]): BuiltGroupSpec {
    return mock<BuiltGroupSpec>({
      name,
      resources: resourceKeys.map(keys => mock<BuiltResourceUnit>({ resource: { gpu: { attributes: keys.map(key => ({ key, value: "true" })) } } }))
    });
  }
});
