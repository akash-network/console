import { describe, expect, it } from "vitest";

import {
  allowedOnlineDifference,
  compareNetworkCapacity,
  compareOnlineSets,
  compareProviderDetails,
  compareUptimes,
  isWithinAbsoluteTolerance,
  isWithinRelativeTolerance
} from "@src/parity/checks/provider-comparison";
import type { LegacyProvider, NetworkCapacity, NormalizedProvider, ProviderUptime } from "@src/parity/checks/provider-normalizers";

const CAPACITY = { cpu: 4_000, gpu: 2, memory: 4_096, ephemeralStorage: 10_000, persistentStorage: 0 };

describe("provider comparison", () => {
  describe("compareOnlineSets", () => {
    it("splits the online providers into both sides, legacy only and inventory only, saying where the other side has each", () => {
      const legacy = [provider("akash1a"), provider("akash1b"), provider("akash1c"), provider("akash1d", { isOnline: false })];
      const inventory = [provider("akash1a"), provider("akash1b", { isOnline: false }), provider("akash1d"), provider("akash1e")];

      const comparison = compareOnlineSets(legacy, inventory, { maxCount: 3, maxRatio: 0.05 });

      expect(comparison).toEqual({
        onBoth: ["akash1a"],
        legacyOnly: [
          { owner: "akash1b", otherSide: "offline" },
          { owner: "akash1c", otherSide: "not listed" }
        ],
        inventoryOnly: [
          { owner: "akash1d", otherSide: "offline" },
          { owner: "akash1e", otherSide: "not listed" }
        ],
        allowedDifference: 3
      });
    });

    it("sorts the owners and sizes the allowed difference by every provider online on either side", () => {
      const legacy = ["akash1z", "akash1y", "akash1x", "akash1w"].map(owner => provider(owner));
      const inventory = ["akash1z", "akash1y", "akash1d", "akash1c", "akash1b", "akash1a"].map(owner => provider(owner));

      const comparison = compareOnlineSets(legacy, inventory, { maxCount: 0, maxRatio: 0.5 });

      expect(comparison).toMatchObject({
        onBoth: ["akash1y", "akash1z"],
        legacyOnly: [{ owner: "akash1w" }, { owner: "akash1x" }],
        inventoryOnly: [{ owner: "akash1a" }, { owner: "akash1b" }, { owner: "akash1c" }, { owner: "akash1d" }],
        allowedDifference: 4
      });
    });
  });

  describe("allowedOnlineDifference", () => {
    it.each([
      [0, 3],
      [79, 3],
      [80, 4],
      [200, 10]
    ])("allows %i providers in the union to differ by %i", (unionSize, allowed) => {
      expect(allowedOnlineDifference(unionSize, { maxCount: 3, maxRatio: 0.05 })).toBe(allowed);
    });
  });

  describe("compareProviderDetails", () => {
    it("agrees on identical providers and compares their capacity", () => {
      expect(compareProviderDetails(provider("akash1a"), provider("akash1a"), 0.05)).toEqual({ mismatches: [], capacityCompared: true });
    });

    it("reports each exact field that differs", () => {
      const inventory = provider("akash1a", { akashVersion: "0.6.5", cosmosSdkVersion: "0.47.0", ipCountryCode: "US", ipRegionCode: "QC" });

      const { mismatches } = compareProviderDetails(provider("akash1a"), inventory, 0.05);

      expect(mismatches).toEqual([
        { subject: "provider akash1a.akashVersion", expected: "0.6.4", actual: "0.6.5" },
        { subject: "provider akash1a.cosmosSdkVersion", expected: "0.45.16", actual: "0.47.0" },
        { subject: "provider akash1a.ipCountryCode", expected: "CA", actual: "US" },
        { subject: "provider akash1a.ipRegionCode", expected: "ON", actual: "QC" }
      ]);
    });

    it("allows coordinates a hundredth of a degree apart", () => {
      const { mismatches } = compareProviderDetails(provider("akash1a"), provider("akash1a", { ipLat: 43.655, ipLon: -79.3732 }), 0.05);

      expect(mismatches).toEqual([]);
    });

    it("reports coordinates further apart or known on one side only", () => {
      const { mismatches } = compareProviderDetails(provider("akash1a"), provider("akash1a", { ipLat: 43.67, ipLon: null }), 0.05);

      expect(mismatches).toEqual([
        { subject: "provider akash1a.ipLat", expected: 43.65, actual: 43.67 },
        { subject: "provider akash1a.ipLon", expected: -79.38, actual: null }
      ]);
    });

    it("reports differing GPU models", () => {
      const { mismatches } = compareProviderDetails(provider("akash1a"), provider("akash1a", { gpuModels: ["nvidia/a100/40Gi/pcie"] }), 0.05);

      expect(mismatches).toEqual([{ subject: "provider akash1a.gpuModels", expected: ["nvidia/h100/80Gi/sxm5"], actual: ["nvidia/a100/40Gi/pcie"] }]);
    });

    it("reports each resource whose total is further apart than the tolerance", () => {
      const inventory = provider("akash1a", { capacity: { ...CAPACITY, cpu: 4_200, gpu: 3, memory: 4_400 } });

      const { mismatches } = compareProviderDetails(provider("akash1a"), inventory, 0.05);

      expect(mismatches).toEqual([
        { subject: "provider akash1a.capacity.gpu", expected: 2, actual: 3 },
        { subject: "provider akash1a.capacity.memory", expected: 4_096, actual: 4_400 }
      ]);
    });

    it("leaves capacity out when the legacy side serves none", () => {
      const inventory = provider("akash1a", { capacity: { ...CAPACITY, cpu: 1 } });

      expect(compareProviderDetails(provider("akash1a", { capacity: null }), inventory, 0.05)).toEqual({ mismatches: [], capacityCompared: false });
    });
  });

  describe("compareNetworkCapacity", () => {
    it("agrees on totals within the tolerance", () => {
      expect(compareNetworkCapacity(capacity(80, 100_000), capacity(84, 95_000), 0.05)).toEqual([]);
    });

    it("reports the provider count and each total further apart than the tolerance", () => {
      expect(compareNetworkCapacity(capacity(80, 100_000), capacity(85, 94_000), 0.05)).toEqual([
        { subject: "network-capacity.activeProviderCount", expected: 80, actual: 85 },
        { subject: "network-capacity.cpu", expected: 100_000, actual: 94_000 }
      ]);
    });
  });

  describe("compareUptimes", () => {
    it("compares every window both sides have a value for", () => {
      const legacy = [legacyProvider("akash1a", { uptime1d: 0.9, uptime7d: 0.99, uptime30d: null }), legacyProvider("akash1b", allUptimes(1))];
      const inventory = new Map([
        ["akash1a", { uptime1d: 0.7, uptime7d: 0.95, uptime30d: 0.2 }],
        ["akash1b", allUptimes(1)]
      ]);

      const comparison = compareUptimes(legacy, inventory, 0.1);

      expect(comparison).toEqual({ compared: 2, mismatches: [{ subject: "uptime akash1a.uptime1d", expected: 0.9, actual: 0.7 }] });
    });

    it("skips providers missing on the inventory side or without a shared window", () => {
      const legacy = [legacyProvider("akash1a", allUptimes(1)), legacyProvider("akash1b", allUptimes(null))];
      const inventory = new Map([["akash1b", allUptimes(0.5)]]);

      expect(compareUptimes(legacy, inventory, 0.1)).toEqual({ compared: 0, mismatches: [] });
    });
  });

  describe("isWithinRelativeTolerance", () => {
    it.each([
      [100, 105, 0.05, true],
      [100, 106, 0.05, false],
      [106, 100, 0.05, false],
      [0, 0, 0, true],
      [0, 1, 0.5, false],
      [-100, -104, 0.05, true]
    ])("judges %d against %d at %d as %s", (expected, actual, tolerance, within) => {
      expect(isWithinRelativeTolerance(expected, actual, tolerance)).toBe(within);
    });
  });

  describe("isWithinAbsoluteTolerance", () => {
    it.each([
      [0.5, 0.6, 0.1, true],
      [0.5, 0.61, 0.1, false],
      [0.61, 0.5, 0.1, false],
      [null, null, 0.1, true],
      [null, 0.5, 0.1, false],
      [0.5, null, 0.1, false],
      [null, 0.05, 0.1, false],
      [0.05, null, 0.1, false],
      [0.5, 0.75, 0.25, true]
    ])("judges %j against %j at %d as %s", (expected, actual, tolerance, within) => {
      expect(isWithinAbsoluteTolerance(expected, actual, tolerance)).toBe(within);
    });
  });

  function provider(owner: string, overrides: Partial<NormalizedProvider> = {}): NormalizedProvider {
    return {
      owner,
      hostUri: `https://${owner}.test:8443`,
      isOnline: true,
      akashVersion: "0.6.4",
      cosmosSdkVersion: "0.45.16",
      ipCountryCode: "CA",
      ipRegionCode: "ON",
      ipLat: 43.65,
      ipLon: -79.38,
      gpuModels: ["nvidia/h100/80Gi/sxm5"],
      capacity: CAPACITY,
      ...overrides
    };
  }

  function legacyProvider(owner: string, uptime: ProviderUptime): LegacyProvider {
    return { ...provider(owner), uptime };
  }

  function allUptimes(value: number | null): ProviderUptime {
    return { uptime1d: value, uptime7d: value, uptime30d: value };
  }

  function capacity(activeProviderCount: number, cpu: number): NetworkCapacity {
    return { activeProviderCount, totals: { ...CAPACITY, cpu } };
  }
});
