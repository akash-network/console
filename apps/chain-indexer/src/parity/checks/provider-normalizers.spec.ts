import { describe, expect, it } from "vitest";

import type { NormalizedProvider } from "@src/parity/checks/provider-normalizers";
import {
  dedupeByHostUri,
  normalizeInventoryProviders,
  normalizeInventoryUptimes,
  normalizeLegacyProviders,
  normalizeNetworkCapacity,
  normalizeVersion
} from "@src/parity/checks/provider-normalizers";

const USAGE = { active: 1, pending: 2, available: 3 };

const HOST = "https://shared.test:8443";

describe("provider normalizers", () => {
  it("reduces both provider shapes to the same fields", () => {
    const [legacy] = normalizeLegacyProviders([
      {
        owner: "akash1a",
        hostUri: "https://a.test:8443",
        isOnline: true,
        isValidVersion: true,
        akashVersion: "v0.6.4",
        cosmosSdkVersion: "v0.45.16",
        ipRegionCode: "ON",
        ipCountryCode: "CA",
        ipLat: "43.6532",
        ipLon: -79.3832,
        uptime1d: 0.5,
        uptime7d: null,
        stats: { cpu: USAGE, gpu: USAGE, memory: USAGE, storage: { ephemeral: USAGE, persistent: { active: 0, pending: 0, available: 10 } } },
        gpuModels: [
          { vendor: "nvidia", model: "h100", ram: "80Gi", interface: "sxm5" },
          { vendor: "nvidia", model: "a100", ram: "40Gi", interface: "pcie" }
        ]
      }
    ]);
    const [inventory] = normalizeInventoryProviders({
      data: [
        {
          owner: "akash1a",
          hostUri: "https://a.test:8443",
          isOnline: true,
          akashVersion: "0.6.4",
          cosmosSdkVersion: "0.45.16",
          ipRegionCode: "ON",
          ipCountryCode: "CA",
          ipLat: 43.6532,
          ipLon: -79.3832,
          stats: { cpu: USAGE, gpu: USAGE, memory: USAGE, ephemeralStorage: USAGE, persistentStorage: { active: 4, pending: 0, available: 6 } },
          nodes: [{ gpus: [gpu("h100", "80Gi", "sxm5"), gpu("h100", "80Gi", "sxm5")] }, { gpus: [gpu("a100", "40Gi", "pcie")] }]
        }
      ]
    });

    const shared: NormalizedProvider = {
      owner: "akash1a",
      hostUri: "https://a.test:8443",
      isOnline: true,
      akashVersion: "0.6.4",
      cosmosSdkVersion: "0.45.16",
      ipCountryCode: "CA",
      ipRegionCode: "ON",
      ipLat: 43.6532,
      ipLon: -79.3832,
      gpuModels: ["nvidia/a100/40Gi/pcie", "nvidia/h100/80Gi/sxm5"],
      capacity: { cpu: 6, gpu: 6, memory: 6, ephemeralStorage: 6, persistentStorage: 10 }
    };
    expect(legacy).toEqual({ ...shared, uptime: { uptime1d: 0.5, uptime7d: null, uptime30d: null } });
    expect(inventory).toEqual(shared);
  });

  it("serves no legacy capacity for a provider below the Cosmos SDK version the legacy API reads free resources from", () => {
    const [legacy] = normalizeLegacyProviders([legacyProvider({ isValidVersion: false })]);

    expect(legacy.capacity).toBeNull();
  });

  it("treats a whitespace-only legacy coordinate as unknown instead of 0", () => {
    const [legacy] = normalizeLegacyProviders([legacyProvider({ ipLat: " ", ipLon: "\t" })]);

    expect(legacy).toMatchObject({ ipLat: null, ipLon: null });
  });

  it("keeps a legacy coordinate surrounded by whitespace", () => {
    const [legacy] = normalizeLegacyProviders([legacyProvider({ ipLat: " 43.65 ", ipLon: 0 })]);

    expect(legacy).toMatchObject({ ipLat: 43.65, ipLon: 0 });
  });

  it("treats a null legacy coordinate as unknown", () => {
    const [legacy] = normalizeLegacyProviders([legacyProvider({ ipLat: null })]);

    expect(legacy.ipLat).toBeNull();
  });

  it("treats empty and unparseable legacy locations as unknown", () => {
    const [legacy] = normalizeLegacyProviders([legacyProvider({ ipLat: "", ipLon: "north", ipCountryCode: "", ipRegionCode: null })]);

    expect(legacy).toMatchObject({ ipLat: null, ipLon: null, ipCountryCode: null, ipRegionCode: null });
  });

  it("treats whitespace-only location codes on either side as unknown", () => {
    const [legacy] = normalizeLegacyProviders([legacyProvider({ ipCountryCode: " ", ipRegionCode: "\t" })]);
    const [inventory] = normalizeInventoryProviders({ data: [inventoryProvider({ ipCountryCode: " ", ipRegionCode: "\t" })] });

    expect(legacy).toMatchObject({ ipCountryCode: null, ipRegionCode: null });
    expect(inventory).toMatchObject({ ipCountryCode: null, ipRegionCode: null });
  });

  it("trims location codes, host URIs and GPU model parts on either side before they are compared", () => {
    const [legacy] = normalizeLegacyProviders([
      legacyProvider({
        hostUri: " https://a.test:8443 ",
        ipCountryCode: " CA ",
        ipRegionCode: "ON ",
        gpuModels: [{ vendor: " nvidia", model: "h100 ", ram: " 80Gi ", interface: "sxm5\n" }]
      })
    ]);
    const [inventory] = normalizeInventoryProviders({
      data: [
        inventoryProvider({ hostUri: "https://a.test:8443\t", ipCountryCode: " CA", ipRegionCode: " ON", nodes: [{ gpus: [gpu(" h100", "80Gi ", " sxm5")] }] })
      ]
    });

    const trimmed = { hostUri: "https://a.test:8443", ipCountryCode: "CA", ipRegionCode: "ON", gpuModels: ["nvidia/h100/80Gi/sxm5"] };
    expect(legacy).toMatchObject(trimmed);
    expect(inventory).toMatchObject(trimmed);
  });

  it("rejects a legacy list that is not in the documented shape", () => {
    expect(() => normalizeLegacyProviders({ data: [] })).toThrow();
  });

  it("reduces either network capacity to the provider count and per-resource totals", () => {
    const totals = (total: number) => ({ active: 1, pending: 1, available: total - 2, total });

    const capacity = normalizeNetworkCapacity({
      activeProviderCount: 80,
      nodeCount: 450,
      resources: { cpu: totals(10), gpu: totals(20), memory: totals(30), storage: { ephemeral: totals(40), persistent: totals(50), total: totals(90) } }
    });

    expect(capacity).toEqual({ activeProviderCount: 80, totals: { cpu: 10, gpu: 20, memory: 30, ephemeralStorage: 40, persistentStorage: 50 } });
  });

  it("indexes provider-inventory's uptimes by owner", () => {
    const uptimes = normalizeInventoryUptimes({ providers: [{ owner: "akash1a", uptime1d: 1, uptime7d: 0.5, uptime30d: null }] });

    expect(uptimes).toEqual(new Map([["akash1a", { uptime1d: 1, uptime7d: 0.5, uptime30d: null }]]));
  });

  describe("normalizeVersion", () => {
    it.each([
      ["v0.45.16", "0.45.16"],
      [" 0.6.4 ", "0.6.4"],
      ["", null],
      ["v", null],
      ["1.0.0-rev1", "1.0.0-rev1"],
      [null, null],
      [undefined, null]
    ])("normalizes %j to %j", (version, expected) => {
      expect(normalizeVersion(version)).toBe(expected);
    });
  });

  describe("dedupeByHostUri", () => {
    it("keeps an online provider over an offline one on the same host", () => {
      const providers = [provider("akash1a", false), provider("akash1b", true)];

      expect(dedupeByHostUri(providers, new Map()).map(({ owner }) => owner)).toEqual(["akash1b"]);
    });

    it("keeps an online provider over an offline one the legacy list kept", () => {
      const providers = [provider("akash1a", true), provider("akash1b", false)];

      expect(dedupeByHostUri(providers, new Map([[HOST, "akash1b"]])).map(({ owner }) => owner)).toEqual(["akash1a"]);
    });

    it("keeps the owner the legacy list kept among providers equally online", () => {
      const providers = [provider("akash1a", true), provider("akash1b", true), provider("akash1c", true)];

      expect(dedupeByHostUri(providers, new Map([[HOST, "akash1b"]])).map(({ owner }) => owner)).toEqual(["akash1b"]);
    });

    it("keeps the first listed provider when the legacy list kept none of them", () => {
      const providers = [provider("akash1a", true), provider("akash1b", true)];

      expect(dedupeByHostUri(providers, new Map()).map(({ owner }) => owner)).toEqual(["akash1a"]);
    });

    it("keeps providers on different hosts apart", () => {
      const providers = [provider("akash1a", true), { ...provider("akash1b", true), hostUri: "https://other.test:8443" }];

      expect(dedupeByHostUri(providers, new Map()).map(({ owner }) => owner)).toEqual(["akash1a", "akash1b"]);
    });
  });

  function provider(owner: string, isOnline: boolean): NormalizedProvider {
    return {
      owner,
      hostUri: HOST,
      isOnline,
      akashVersion: null,
      cosmosSdkVersion: null,
      ipCountryCode: null,
      ipRegionCode: null,
      ipLat: null,
      ipLon: null,
      gpuModels: [],
      capacity: null
    };
  }

  function legacyProvider(overrides: Record<string, unknown>) {
    return {
      owner: "akash1a",
      hostUri: "https://a.test:8443",
      isOnline: true,
      isValidVersion: true,
      stats: { cpu: USAGE, gpu: USAGE, memory: USAGE, storage: { ephemeral: USAGE, persistent: USAGE } },
      gpuModels: [],
      ...overrides
    };
  }

  function inventoryProvider(overrides: Record<string, unknown>) {
    return {
      owner: "akash1a",
      hostUri: "https://a.test:8443",
      isOnline: true,
      akashVersion: null,
      cosmosSdkVersion: null,
      ipRegionCode: null,
      ipCountryCode: null,
      ipLat: null,
      ipLon: null,
      stats: { cpu: USAGE, gpu: USAGE, memory: USAGE, ephemeralStorage: USAGE, persistentStorage: USAGE },
      nodes: [],
      ...overrides
    };
  }

  function gpu(name: string, memorySize: string, gpuInterface: string) {
    return { vendor: "nvidia", name, modelId: "1", interface: gpuInterface, memorySize };
  }
});
