import nock from "nock";
import { afterEach, describe, expect, it } from "vitest";

import type { ProvidersCheckConfig } from "@src/parity/checks/providers.check";
import { createProvidersCheck, LISTED_OWNERS_LIMIT, ProvidersCheck } from "@src/parity/checks/providers.check";

const LEGACY = "https://legacy.test";
const INVENTORY = "https://inventory.test";
const GRACE_MINUTES = 180;

describe(ProvidersCheck.name, () => {
  afterEach(() => {
    nock.cleanAll();
    nock.enableNetConnect();
  });

  it("passes when the online sets, each shared provider, the network totals and the uptimes agree", async () => {
    const { check } = setup({ uptimeTolerance: 0.1 });

    const result = await check.run();

    expect(result).toEqual({
      name: "providers",
      status: "pass",
      summary:
        "online-set: 2 online on both, 0 legacy only, 0 inventory only (at most 3 allowed); provider-details: 2 providers online on both sides agree; network-capacity: totals agree over 2 legacy and 2 inventory providers; uptime: 3 providers agree",
      mismatches: []
    });
    expect(nock.isDone()).toBe(true);
  });

  it("tolerates capacity, network totals and uptime that moved between the two samples", async () => {
    const { check } = setup({
      uptimeTolerance: 0.1,
      inventoryProviders: [
        inventoryProvider("akash1a", { cpuAvailable: 1_150 }),
        inventoryProvider("akash1b"),
        inventoryProvider("akash1c", { isOnline: false })
      ],
      inventoryCapacity: networkCapacity({ activeProviderCount: 2, cpuTotal: 7_800 }),
      inventoryUptimes: [uptime("akash1a", 0.95), uptime("akash1b", 0.99), uptime("akash1c", 0.99)]
    });

    const result = await check.run();

    expect(result.status).toBe("pass");
  });

  it("lists the providers online on one side only while the drift stays within tolerance", async () => {
    const { check } = setup({
      inventoryProviders: [inventoryProvider("akash1a"), inventoryProvider("akash1b", { isOnline: false }), inventoryProvider("akash1c")]
    });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain(
      "online-set: 1 online on both, 1 legacy only, 1 inventory only (at most 3 allowed); legacy only: akash1b (offline); inventory only: akash1c (offline); provider-details"
    );
  });

  it("fails with each differing owner once the online sets drift past the allowed difference", async () => {
    const { check } = setup({
      onlineMaxDiff: 1,
      inventoryProviders: [inventoryProvider("akash1a"), inventoryProvider("akash1b", { isOnline: false }), inventoryProvider("akash1c")]
    });

    const result = await check.run();

    expect(result.status).toBe("fail");
    expect(result.mismatches).toEqual([
      { subject: "online-set", expected: "at most 1 providers online on one side only", actual: 2 },
      { subject: "online-set.akash1b", expected: "online", actual: "offline" },
      { subject: "online-set.akash1c", expected: "offline", actual: "online" }
    ]);
  });

  it("caps the owners it lists when many providers drift", async () => {
    const owners = Array.from({ length: LISTED_OWNERS_LIMIT + 2 }, (_, index) => `akash1x${String(index).padStart(2, "0")}`);
    const { check } = setup({
      onlineMaxDiff: 0,
      inventoryProviders: [
        inventoryProvider("akash1a"),
        inventoryProvider("akash1b"),
        inventoryProvider("akash1c", { isOnline: false }),
        ...owners.map(owner => inventoryProvider(owner))
      ]
    });

    const result = await check.run();

    expect(result.mismatches).toHaveLength(LISTED_OWNERS_LIMIT + 1);
    expect(result.summary).toContain(`${owners[LISTED_OWNERS_LIMIT - 1]} (not listed) and 2 more`);
  });

  it("keeps the provider the legacy list kept for a host that several owners share", async () => {
    const { check } = setup({
      legacyProviders: [
        legacyProvider("akash1a"),
        legacyProvider("akash1z", { hostUri: "https://akash1b.test:8443" }),
        legacyProvider("akash1c", { isOnline: false })
      ],
      inventoryProviders: [
        inventoryProvider("akash1a"),
        inventoryProvider("akash1b"),
        inventoryProvider("akash1z", { hostUri: "https://akash1b.test:8443" }),
        inventoryProvider("akash1c", { isOnline: false })
      ]
    });

    const result = await check.run();

    expect(result.summary).toContain("online-set: 2 online on both, 0 legacy only, 0 inventory only");
  });

  it("reports each field that differs for a provider online on both sides", async () => {
    const { check } = setup({
      inventoryProviders: [
        inventoryProvider("akash1a", { akashVersion: "0.6.5", ipLat: 43.7, gpuModel: "a100", cpuAvailable: 3_000 }),
        inventoryProvider("akash1b"),
        inventoryProvider("akash1c", { isOnline: false })
      ]
    });

    const result = await check.run();

    expect(result.status).toBe("fail");
    expect(result.mismatches).toEqual([
      { subject: "provider akash1a.akashVersion", expected: "0.6.4", actual: "0.6.5" },
      { subject: "provider akash1a.ipLat", expected: 43.6532, actual: 43.7 },
      { subject: "provider akash1a.gpuModels", expected: ["nvidia/h100/80Gi/sxm5"], actual: ["nvidia/a100/80Gi/sxm5"] },
      { subject: "provider akash1a.capacity.cpu", expected: 4_000, actual: 6_000 }
    ]);
    expect(result.summary).toContain("provider-details: 2 providers online on both sides compared, 4 differences");
  });

  it("leaves capacity out for a provider the legacy API serves no free resources for", async () => {
    const { check } = setup({
      legacyProviders: [legacyProvider("akash1a", { isValidVersion: false }), legacyProvider("akash1b"), legacyProvider("akash1c", { isOnline: false })]
    });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain("capacity not compared for 1 the legacy API serves no free resources for");
  });

  it("skips the provider details when no provider is online on both sides", async () => {
    const { check } = setup({ inventoryProviders: [inventoryProvider("akash1a", { isOnline: false }), inventoryProvider("akash1b", { isOnline: false })] });

    const result = await check.run();

    expect(result.summary).toContain("provider-details: skipped (no provider online on both sides)");
  });

  it("fails on network totals further apart than the tolerance", async () => {
    const { check } = setup({ inventoryCapacity: networkCapacity({ activeProviderCount: 3, cpuTotal: 10_000 }) });

    const result = await check.run();

    expect(result.mismatches).toEqual([
      { subject: "network-capacity.activeProviderCount", expected: 2, actual: 3 },
      { subject: "network-capacity.cpu", expected: 8_000, actual: 10_000 }
    ]);
    expect(result.summary).toContain("network-capacity: 2 totals differ over 2 legacy and 3 inventory providers");
  });

  it("names a single network total that differs", async () => {
    const { check } = setup({ inventoryCapacity: networkCapacity({ activeProviderCount: 2, cpuTotal: 10_000 }) });

    const result = await check.run();

    expect(result.summary).toContain("network-capacity: 1 total differs over 2 legacy and 2 inventory providers; uptime");
  });

  it("fails on an uptime further apart than the tolerance", async () => {
    const { check } = setup({ uptimeTolerance: 0.1, inventoryUptimes: [uptime("akash1a", 0.8), uptime("akash1b", 0.99), uptime("akash1c", 0.99)] });

    const result = await check.run();

    expect(result.mismatches).toEqual([
      { subject: "uptime akash1a.uptime1d", expected: 0.99, actual: 0.8 },
      { subject: "uptime akash1a.uptime7d", expected: 0.99, actual: 0.8 },
      { subject: "uptime akash1a.uptime30d", expected: 0.99, actual: 0.8 }
    ]);
  });

  it("skips the uptime comparison when no provider has an uptime on both sides", async () => {
    const { check } = setup({ uptimeTolerance: 0.1, inventoryUptimes: [] });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain("uptime: skipped (no provider with an uptime on both sides)");
  });

  it("says when the uptime comparison is not configured", async () => {
    const { check } = setup({});

    const result = await check.run();

    expect(result.summary).toContain("uptime: skipped (PARITY_PROVIDER_UPTIME_TOLERANCE is not set)");
  });

  it("agrees on a single provider's uptime", async () => {
    const { check } = setup({ uptimeTolerance: 0.1, inventoryUptimes: [uptime("akash1a", 0.99)] });

    const result = await check.run();

    expect(result.summary).toContain("uptime: 1 provider agrees");
  });

  it("counts a single difference for a single provider's uptime", async () => {
    const { check } = setup({ uptimeTolerance: 0.1, inventoryUptimes: [{ owner: "akash1a", uptime1d: 0.5, uptime7d: null, uptime30d: null }] });

    const result = await check.run();

    expect(result.summary).toContain("uptime: 1 provider compared, 1 difference");
  });

  it("keeps the other parts' results when one endpoint fails", async () => {
    const { check } = setup({ uptimeTolerance: 0.1, inventoryCapacityStatus: 503 });

    const result = await check.run();

    expect(result.status).toBe("fail");
    expect(result.summary).toContain("online-set: 2 online on both");
    expect(result.summary).toContain("uptime: 3 providers agree");
    expect(result.mismatches).toEqual([
      {
        subject: "network-capacity",
        expected: "HTTP 200 from both sides",
        actual: `${INVENTORY}/v1/network-capacity?graceMinutes=${GRACE_MINUTES} returned HTTP 503`
      }
    ]);
  });

  it("fails both provider list parts on one request when a provider list is unreachable", async () => {
    const { check } = setup({ legacyProvidersStatus: 500 });

    const result = await check.run();

    expect(result.status).toBe("fail");
    expect(result.mismatches.map(mismatch => mismatch.subject)).toEqual(["online-set", "provider-details"]);
    expect(result.summary).toContain("network-capacity: totals agree");
    expect(nock.isDone()).toBe(true);
  });

  it("fails a part whose response is not in the documented shape", async () => {
    const { check } = setup({ inventoryCapacity: { activeProviderCount: 2 } });

    const result = await check.run();

    expect(result.status).toBe("fail");
    expect(result.summary).toContain("network-capacity: threw:");
  });

  describe("createProvidersCheck", () => {
    it("skips the check with a reason when provider-inventory's URL is not set", async () => {
      const check = createProvidersCheck(fetch, providersConfig({ PARITY_PROVIDER_INVENTORY_BASE_URL: undefined }));

      const result = await check.run();

      expect(result).toEqual({
        name: "providers",
        status: "skipped",
        summary: "LEGACY_API_BASE_URL and PARITY_PROVIDER_INVENTORY_BASE_URL are not both set",
        mismatches: []
      });
    });

    it("skips the check with a reason when the legacy API's URL is not set", async () => {
      const check = createProvidersCheck(fetch, providersConfig({ LEGACY_API_BASE_URL: undefined }));

      const result = await check.run();

      expect(result.status).toBe("skipped");
    });

    it("builds the check from the configured URLs and tolerances", async () => {
      mockEndpoints({ uptimeTolerance: 0.1 });
      const check = createProvidersCheck(fetch, providersConfig({ PARITY_PROVIDER_UPTIME_TOLERANCE: 0.1 }));

      const result = await check.run();

      expect(result.status).toBe("pass");
      expect(nock.isDone()).toBe(true);
    });

    function providersConfig(overrides: Partial<ProvidersCheckConfig>): ProvidersCheckConfig {
      return {
        LEGACY_API_BASE_URL: LEGACY,
        PARITY_PROVIDER_INVENTORY_BASE_URL: INVENTORY,
        PARITY_PROVIDER_GRACE_MINUTES: GRACE_MINUTES,
        PARITY_PROVIDER_ONLINE_MAX_DIFF: 3,
        PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO: 0.05,
        PARITY_PROVIDER_CAPACITY_TOLERANCE: 0.05,
        PARITY_PROVIDER_NETWORK_TOLERANCE: 0.05,
        PARITY_PROVIDER_UPTIME_TOLERANCE: undefined,
        ...overrides
      };
    }
  });

  interface EndpointInput {
    uptimeTolerance?: number;
    legacyProviders?: unknown[];
    legacyProvidersStatus?: number;
    inventoryProviders?: unknown[];
    legacyCapacity?: unknown;
    inventoryCapacity?: unknown;
    inventoryCapacityStatus?: number;
    inventoryUptimes?: unknown[];
  }

  function mockEndpoints(input: EndpointInput) {
    nock.disableNetConnect();
    nock(LEGACY)
      .get("/v1/providers")
      .reply(
        input.legacyProvidersStatus ?? 200,
        input.legacyProviders ?? [legacyProvider("akash1a"), legacyProvider("akash1b"), legacyProvider("akash1c", { isOnline: false })]
      )
      .get("/v1/network-capacity")
      .reply(200, input.legacyCapacity ?? networkCapacity({ activeProviderCount: 2, cpuTotal: 8_000 }));
    nock(INVENTORY)
      .get("/v1/providers")
      .reply(200, {
        data: input.inventoryProviders ?? [inventoryProvider("akash1a"), inventoryProvider("akash1b"), inventoryProvider("akash1c", { isOnline: false })]
      })
      .get("/v1/network-capacity")
      .query({ graceMinutes: String(GRACE_MINUTES) })
      .reply(input.inventoryCapacityStatus ?? 200, input.inventoryCapacity ?? networkCapacity({ activeProviderCount: 2, cpuTotal: 8_000 }));
    if (input.uptimeTolerance !== undefined) {
      nock(INVENTORY)
        .get("/v1/provider-uptime")
        .reply(200, { providers: input.inventoryUptimes ?? [uptime("akash1a", 0.99), uptime("akash1b", 0.99), uptime("akash1c", 0.99)] });
    }
  }

  function legacyProvider(owner: string, overrides: { isOnline?: boolean; isValidVersion?: boolean; hostUri?: string } = {}) {
    return {
      owner,
      name: null,
      hostUri: overrides.hostUri ?? `https://${owner}.test:8443`,
      createdHeight: 1,
      isOnline: overrides.isOnline ?? true,
      isValidVersion: overrides.isValidVersion ?? true,
      akashVersion: "v0.6.4",
      cosmosSdkVersion: "v0.45.16",
      ipRegion: "Ontario",
      ipRegionCode: "ON",
      ipCountry: "Canada",
      ipCountryCode: "CA",
      ipLat: "43.6532",
      ipLon: "-79.3832",
      uptime1d: 0.99,
      uptime7d: 0.99,
      uptime30d: 0.99,
      stats: {
        cpu: { active: 1_000, pending: 0, available: 3_000 },
        gpu: { active: 1, pending: 0, available: 1 },
        memory: { active: 1_024, pending: 0, available: 3_072 },
        storage: { ephemeral: { active: 0, pending: 0, available: 10_000 }, persistent: { active: 0, pending: 0, available: 0 } }
      },
      gpuModels: [{ vendor: "nvidia", model: "h100", ram: "80Gi", interface: "sxm5" }],
      attributes: []
    };
  }

  function inventoryProvider(
    owner: string,
    overrides: { isOnline?: boolean; hostUri?: string; akashVersion?: string; ipLat?: number; gpuModel?: string; cpuAvailable?: number } = {}
  ) {
    const gpu = { vendor: "nvidia", name: overrides.gpuModel ?? "h100", modelId: "2330", interface: "sxm5", memorySize: "80Gi" };
    return {
      owner,
      hostUri: overrides.hostUri ?? `https://${owner}.test:8443`,
      isOnline: overrides.isOnline ?? true,
      isOnlineSince: null,
      lastSeenAt: null,
      akashVersion: overrides.akashVersion ?? "0.6.4",
      cosmosSdkVersion: "0.45.16",
      ip: "203.0.113.10",
      ipRegion: "Ontario",
      ipRegionCode: "ON",
      ipCountry: "Canada",
      ipCountryCode: "CA",
      ipLat: overrides.ipLat ?? 43.6532,
      ipLon: -79.3832,
      leaseCount: 3,
      deploymentCount: 3,
      stats: {
        cpu: { active: 2_000, pending: 1_000, available: overrides.cpuAvailable ?? 1_000 },
        gpu: { active: 2, pending: 0, available: 0 },
        memory: { active: 2_048, pending: 0, available: 2_048 },
        ephemeralStorage: { active: 1_000, pending: 0, available: 9_000 },
        persistentStorage: { active: 0, pending: 0, available: 0 }
      },
      nodes: [{ name: "node1", gpus: [gpu, gpu], cpus: [] }]
    };
  }

  function networkCapacity(input: { activeProviderCount: number; cpuTotal: number; gpuTotal?: number }) {
    const totals = (total: number) => ({ active: 0, pending: 0, available: total, total });
    return {
      activeProviderCount: input.activeProviderCount,
      resources: {
        cpu: totals(input.cpuTotal),
        gpu: totals(input.gpuTotal ?? 4),
        memory: totals(8_192),
        storage: { ephemeral: totals(20_000), persistent: totals(0), total: totals(20_000) }
      }
    };
  }

  function uptime(owner: string, value: number) {
    return { owner, uptime1d: value, uptime7d: value, uptime30d: value };
  }

  function setup(input: EndpointInput & { onlineMaxDiff?: number }) {
    mockEndpoints(input);
    const check = new ProvidersCheck(fetch, {
      legacyBaseUrl: LEGACY,
      inventoryBaseUrl: INVENTORY,
      graceMinutes: GRACE_MINUTES,
      onlineSet: { maxCount: input.onlineMaxDiff ?? 3, maxRatio: 0.05 },
      capacityTolerance: 0.05,
      networkTolerance: 0.05,
      uptimeTolerance: input.uptimeTolerance
    });
    return { check };
  }
});
