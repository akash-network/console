import { AuditorSelectionMode, CapabilityFlag, VerificationTier } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { describe, expect, it } from "vitest";

import {
  BidScreeningRequestSchema,
  BidScreeningResponseSchema,
  MAX_PLACEMENT_ATTRIBUTES,
  MAX_REPLICA_COUNT,
  MAX_RESOURCE_UNITS,
  MAX_SIGNED_BY_AUDITORS,
  MAX_STORAGE_VOLUMES
} from "./bid-screening.schema";

describe("BidScreeningRequestSchema", () => {
  it("accepts a replica count up to the cap", () => {
    const result = BidScreeningRequestSchema.safeParse(buildRequest([buildResourceUnit({ count: MAX_REPLICA_COUNT })]));

    expect(result.success).toBe(true);
  });

  it("rejects a replica count beyond the cap", () => {
    const result = BidScreeningRequestSchema.safeParse(buildRequest([buildResourceUnit({ count: MAX_REPLICA_COUNT + 1 })]));

    expect(result.success).toBe(false);
    expect((result as { error: { issues: unknown[] } }).error.issues).toContainEqual(
      expect.objectContaining({ code: "too_big", path: ["resources", 0, "count"] })
    );
  });

  it("accepts resource units up to the cap", () => {
    const result = BidScreeningRequestSchema.safeParse(buildRequest(Array.from({ length: MAX_RESOURCE_UNITS }, () => buildResourceUnit())));

    expect(result.success).toBe(true);
  });

  it("rejects resource units beyond the cap", () => {
    const result = BidScreeningRequestSchema.safeParse(buildRequest(Array.from({ length: MAX_RESOURCE_UNITS + 1 }, () => buildResourceUnit())));

    expect(result.success).toBe(false);
    expect((result as { error: { issues: unknown[] } }).error.issues).toContainEqual(expect.objectContaining({ code: "too_big", path: ["resources"] }));
  });

  it("accepts storage volumes up to the cap", () => {
    const result = BidScreeningRequestSchema.safeParse(buildRequest([buildResourceUnit({ storage: buildStorageVolumes(MAX_STORAGE_VOLUMES, "1") })]));

    expect(result.success).toBe(true);
  });

  it("rejects storage volumes beyond the cap", () => {
    const result = BidScreeningRequestSchema.safeParse(buildRequest([buildResourceUnit({ storage: buildStorageVolumes(MAX_STORAGE_VOLUMES + 1, "1") })]));

    expect(result.success).toBe(false);
    expect((result as { error: { issues: unknown[] } }).error.issues).toContainEqual(
      expect.objectContaining({ code: "too_big", path: ["resources", 0, "resource", "storage"] })
    );
  });

  it("rejects a resource unit that requests no CPU, memory, GPU or storage", () => {
    const result = BidScreeningRequestSchema.safeParse(
      buildRequest([buildResourceUnit({ cpu: "0", memory: "0", gpu: "0", storage: buildStorageVolumes(2, "0") })])
    );

    expect(result.success).toBe(false);
    expect((result as { error: { issues: unknown[] } }).error.issues).toContainEqual(
      expect.objectContaining({ message: "A resource unit must request some CPU, memory, GPU or storage", path: ["resources", 0, "resource"] })
    );
  });

  it.each([
    { requested: "CPU", unit: { cpu: "1", memory: "0", gpu: "0", storage: [] } },
    { requested: "memory", unit: { cpu: "0", memory: "1", gpu: "0", storage: [] } },
    { requested: "GPU", unit: { cpu: "0", memory: "0", gpu: "1", storage: [] } },
    { requested: "storage", unit: { cpu: "0", memory: "0", gpu: "0", storage: [...buildStorageVolumes(1, "0"), ...buildStorageVolumes(1, "1")] } }
  ])("accepts a resource unit that requests only $requested", ({ unit }) => {
    const result = BidScreeningRequestSchema.safeParse(buildRequest([buildResourceUnit(unit)]));

    expect(result.success).toBe(true);
  });

  it.each(["allOf", "anyOf"] as const)("accepts %s auditors up to the cap", list => {
    const result = BidScreeningRequestSchema.safeParse({
      ...buildRequest([buildResourceUnit()]),
      requirements: { signedBy: { [list]: buildAuditors(MAX_SIGNED_BY_AUDITORS) }, attributes: [] }
    });

    expect(result.success).toBe(true);
  });

  it.each(["allOf", "anyOf"] as const)("rejects %s auditors beyond the cap", list => {
    const result = BidScreeningRequestSchema.safeParse({
      ...buildRequest([buildResourceUnit()]),
      requirements: { signedBy: { [list]: buildAuditors(MAX_SIGNED_BY_AUDITORS + 1) }, attributes: [] }
    });

    expect(result.success).toBe(false);
    expect((result as { error: { issues: unknown[] } }).error.issues).toContainEqual(
      expect.objectContaining({ code: "too_big", path: ["requirements", "signedBy", list] })
    );
  });

  it("accepts placement attributes up to the cap", () => {
    const result = BidScreeningRequestSchema.safeParse({
      ...buildRequest([buildResourceUnit()]),
      requirements: { signedBy: {}, attributes: buildPlacementAttributes(MAX_PLACEMENT_ATTRIBUTES) }
    });

    expect(result.success).toBe(true);
  });

  it("rejects placement attributes beyond the cap", () => {
    const result = BidScreeningRequestSchema.safeParse({
      ...buildRequest([buildResourceUnit()]),
      requirements: { signedBy: {}, attributes: buildPlacementAttributes(MAX_PLACEMENT_ATTRIBUTES + 1) }
    });

    expect(result.success).toBe(false);
    expect((result as { error: { issues: unknown[] } }).error.issues).toContainEqual(
      expect.objectContaining({ code: "too_big", path: ["requirements", "attributes"] })
    );
  });

  it.each(["1000", "100000.000000000000000000", "0.5"])("accepts %s as a price amount, as the chain spells DecCoin amounts", amount => {
    const result = BidScreeningRequestSchema.safeParse(buildRequest([buildResourceUnit({ priceAmount: amount })]));

    expect(result.success).toBe(true);
  });

  it.each(["-1", "1.", ".5", "1e3", "1,000", ""])("rejects %j as a price amount", amount => {
    const result = BidScreeningRequestSchema.safeParse(buildRequest([buildResourceUnit({ priceAmount: amount })]));

    expect(result.success).toBe(false);
    expect((result as { error: { issues: unknown[] } }).error.issues).toContainEqual(
      expect.objectContaining({ message: "Must be a non-negative decimal string", path: ["resources", 0, "price", "amount"] })
    );
  });

  function buildAuditors(count: number) {
    return Array.from({ length: count }, (_, index) => `akash1auditor${index}`);
  }

  function buildPlacementAttributes(count: number) {
    return Array.from({ length: count }, (_, index) => ({ key: `region${index}`, value: "us-west" }));
  }

  function buildRequest(resources: ReturnType<typeof buildResourceUnit>[]) {
    return {
      timezone: "America/Chicago",
      requirements: { signedBy: { allOf: [], anyOf: [] }, attributes: [] },
      resources
    };
  }

  function buildResourceUnit(input?: {
    count?: number;
    cpu?: string;
    memory?: string;
    gpu?: string;
    storage?: ReturnType<typeof buildStorageVolumes>;
    priceAmount?: string;
  }) {
    return {
      resource: {
        id: 1,
        cpu: { units: { val: input?.cpu ?? "1000" } },
        memory: { quantity: { val: input?.memory ?? "1073741824" } },
        gpu: { units: { val: input?.gpu ?? "0" } },
        storage: input?.storage ?? buildStorageVolumes(1, "5368709120"),
        endpoints: []
      },
      count: input?.count ?? 1,
      price: { denom: "uakt", amount: input?.priceAmount ?? "1000" }
    };
  }

  function buildStorageVolumes(count: number, quantity: string) {
    return Array.from({ length: count }, (_, index) => ({ name: `volume${index}`, quantity: { val: quantity } }));
  }
});

describe("BidScreeningRequestSchema", () => {
  it("accepts the canonical verification requirement and preserves its enum values", () => {
    const result = BidScreeningRequestSchema.parse(createRequest());

    expect(result.requirements.verification).toEqual({
      minTier: VerificationTier.verification_tier_verified,
      requiredCapabilities: [CapabilityFlag.capability_persistent_storage],
      requiredAuditors: ["akash1auditor"],
      auditorMode: AuditorSelectionMode.auditor_selection_mode_all,
      minAuditorCount: 2
    });
    expect(result.resources[0].resource.endpoints).toEqual([{ kind: "SHARED_HTTP", sequenceNumber: "1" }]);
  });

  it("rejects enum values outside the chain contract", () => {
    const request = createRequest();
    request.requirements.verification.minTier = 99 as VerificationTier;
    request.requirements.verification.requiredCapabilities = [CapabilityFlag.capability_unspecified];

    expect(BidScreeningRequestSchema.safeParse(request).success).toBe(false);
  });
});

describe("BidScreeningResponseSchema", () => {
  it("accepts pass, not-evaluated, and exclusion results", () => {
    const summary = createVerificationSummary();
    const response = {
      providers: [
        createProvider({ outcome: "pass", summary }),
        createProvider({ outcome: "not_evaluated", incompleteFacts: ["snapshot", "attestations"], summary })
      ],
      exclusions: [
        {
          owner: "akash1excluded",
          firstFailure: {
            code: "insufficient_tier",
            actual: VerificationTier.verification_tier_identified,
            required: VerificationTier.verification_tier_verified
          },
          failures: [
            {
              code: "insufficient_tier",
              actual: VerificationTier.verification_tier_identified,
              required: VerificationTier.verification_tier_verified
            },
            { code: "missing_capability", capability: CapabilityFlag.capability_persistent_storage }
          ],
          summary
        }
      ]
    };

    expect(BidScreeningResponseSchema.parse(response)).toEqual(response);
  });

  it("rejects exclusion enum values outside the chain contract", () => {
    const summary = createVerificationSummary();
    const response = {
      providers: [],
      exclusions: [
        {
          owner: "akash1excluded",
          firstFailure: { code: "required_auditor_not_found", mode: 99, missing: ["akash1auditor"] },
          failures: [{ code: "required_auditor_not_found", mode: 99, missing: ["akash1auditor"] }],
          summary
        }
      ]
    };

    expect(BidScreeningResponseSchema.safeParse(response).success).toBe(false);
  });
});

function createRequest() {
  return {
    requirements: {
      signedBy: { allOf: ["akash1legacy"], anyOf: ["akash1existing"] },
      attributes: [{ key: "region", value: "us-west" }],
      verification: {
        minTier: VerificationTier.verification_tier_verified,
        requiredCapabilities: [CapabilityFlag.capability_persistent_storage],
        requiredAuditors: ["akash1auditor"],
        auditorMode: AuditorSelectionMode.auditor_selection_mode_all,
        minAuditorCount: 2
      }
    },
    resources: [
      {
        resource: {
          id: 1,
          cpu: { units: { val: "1000" } },
          memory: { quantity: { val: "1048576" } },
          gpu: { units: { val: "0" } },
          storage: [{ name: "default", quantity: { val: "1073741824" } }],
          endpoints: [{ kind: "SHARED_HTTP" as const, sequenceNumber: "1" }]
        },
        count: 1,
        price: { denom: "uakt", amount: "1000" }
      }
    ],
    timezone: "UTC"
  };
}

function createVerificationSummary() {
  return {
    bestStatusValidTier: VerificationTier.verification_tier_verified,
    tierGateTier: VerificationTier.verification_tier_verified,
    capabilities: [CapabilityFlag.capability_persistent_storage],
    validAttestationCount: 2,
    validAuditors: ["akash1auditor", "akash1auditor2"],
    snapshotState: "current" as const,
    observedHeight: "1234"
  };
}

function createProvider(verification: Record<string, unknown>) {
  return {
    owner: "akash1provider",
    hostUri: "https://provider.example.com:8443",
    isAudited: true,
    createdAt: "2026-08-24T00:00:00.000Z",
    location: "us-west",
    organization: "Akash",
    availableGpus: 2,
    verification,
    incidents: []
  };
}
