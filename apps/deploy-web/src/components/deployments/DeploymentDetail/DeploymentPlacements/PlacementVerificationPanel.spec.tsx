import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ProviderVerificationView } from "@src/types/provider";
import type { PlacementSecurityPolicy, PlacementVerificationPolicy } from "./placementVerificationModel";
import { PlacementVerificationPanel } from "./PlacementVerificationPanel";

import { fireEvent, render, screen } from "@testing-library/react";

describe(PlacementVerificationPanel.name, () => {
  it("shows a legacy-only policy separately from AEP-86", () => {
    setup({ policy: buildPolicy({ legacy: true }) });

    expect(screen.getByText("Legacy auditor policy")).toBeInTheDocument();
    expect(screen.queryByText("Legacy signedBy")).not.toBeInTheDocument();
    openDetails();

    expect(screen.getByText("Legacy signedBy")).toBeInTheDocument();
    expect(screen.getByText("akash1legacy")).toBeInTheDocument();
    expect(screen.queryByText("AEP-86 policy")).not.toBeInTheDocument();
  });

  it("shows a verification-only policy next to current provider facts", () => {
    setup({
      policy: buildPolicy({ verification: buildRequirement() }),
      verification: buildVerification()
    });

    expect(screen.getByText("Requires L2 · 1 auditor · Persistent storage")).toBeInTheDocument();
    expect(screen.getByText("L2 - Verified")).toBeInTheDocument();
    expect(screen.queryByText("AEP-86 policy")).not.toBeInTheDocument();
    openDetails();

    expect(screen.queryByText("Legacy signedBy")).not.toBeInTheDocument();
    expect(screen.getByText("AEP-86 policy")).toBeInTheDocument();
    expect(screen.getAllByText("L2 - Verified")).toHaveLength(3);
    expect(screen.getByText("Any named auditor")).toBeInTheDocument();
    expect(screen.getByText("akash1auditor")).toBeInTheDocument();
    expect(screen.getByText("Current")).toBeInTheDocument();
  });

  it("shows legacy signedBy and AEP-86 requirements together", () => {
    setup({
      policy: buildPolicy({ legacy: true, verification: buildRequirement({ auditorMode: "all" }) }),
      verification: buildVerification()
    });

    openDetails();

    expect(screen.getByText("Legacy signedBy")).toBeInTheDocument();
    expect(screen.getByText("AEP-86 policy")).toBeInTheDocument();
    expect(screen.getByText("All named auditors")).toBeInTheDocument();
  });

  it("shows current provider facts when the placement carries neither policy", () => {
    setup({ policy: buildPolicy({}), verification: buildVerification() });

    expect(screen.getByText("No verification requirement")).toBeInTheDocument();
    openDetails();

    expect(screen.getByText("Auditor-attested tier")).toBeInTheDocument();
  });

  it("renders nothing when neither a placement policy nor provider facts are available", () => {
    const { container } = setup({ policy: buildPolicy({}), verification: null });

    expect(container).toBeEmptyDOMElement();
  });

  it("warns about a tier demotion without implying the lease closes", () => {
    setup({
      policy: buildPolicy({ verification: buildRequirement({ minTier: "L3" }) }),
      verification: buildVerification({ effectiveTier: "L1" })
    });

    expect(screen.getByText("Provider tier is below policy")).toBeInTheDocument();
    openDetails();

    expect(screen.getByText("The current L1 tier is below this placement's L3 policy. The lease remains open.")).toBeInTheDocument();
  });

  it("shows discrepancy grace without treating it as a lease close", () => {
    setup({
      policy: buildPolicy({ verification: buildRequirement({ minTier: "L2" }) }),
      verification: buildVerification({ effectiveTier: "L2", reviewState: "grace" })
    });

    expect(screen.getByText("Verification grace active")).toBeInTheDocument();
    openDetails();

    expect(screen.getByText(/grace preserves the policy tier temporarily; the lease remains open/i)).toBeInTheDocument();
  });

  it("shows an active maintenance window", () => {
    setup({
      policy: buildPolicy({ verification: buildRequirement() }),
      verification: buildVerification({ maintenanceState: "active", maintenanceStatus: "active" })
    });

    expect(screen.getByText("Provider maintenance active")).toBeInTheDocument();
    openDetails();

    expect(screen.getByText(/expected to end/i)).toBeInTheDocument();
  });

  it("shows a scheduled maintenance window", () => {
    setup({
      policy: buildPolicy({ verification: buildRequirement() }),
      verification: buildVerification({ maintenanceState: "scheduled", maintenanceStatus: "scheduled" })
    });

    expect(screen.getByText("L2 - Verified")).toBeInTheDocument();
    openDetails();

    expect(screen.getByText("Provider maintenance scheduled")).toBeInTheDocument();
    expect(screen.getByText(/scheduled to start/i)).toBeInTheDocument();
  });

  it("labels incomplete state as not fully evaluated", () => {
    setup({
      policy: buildPolicy({ verification: buildRequirement() }),
      verification: buildVerification({ complete: false, effectiveTier: null })
    });

    expect(screen.getByText("Not fully evaluated")).toBeInTheDocument();
    openDetails();

    expect(screen.getByText("Verification status incomplete")).toBeInTheDocument();
    expect(screen.getAllByText("Not evaluated").length).toBeGreaterThan(0);
  });

  it("shows a disabled module without suggesting the policy is enforced", () => {
    const verification = buildVerification();
    verification.moduleActive = false;
    setup({ policy: buildPolicy({ verification: buildRequirement({ minAuditorCount: 2, requiredCapabilities: [], requiredAuditors: [] }) }), verification });
    expect(screen.getByText("Requires L2 · 2 auditors")).toBeInTheDocument();
    expect(screen.getByText("Verification inactive")).toBeInTheDocument();
    openDetails();
    expect(screen.getByText("Provider verification is not active")).toBeInTheDocument();
    expect(screen.getByText(/verification is not active on this network/i)).toBeInTheDocument();
    expect(screen.queryByText("Any named auditor")).not.toBeInTheDocument();
    expect(screen.getByText("None")).toBeInTheDocument();
    expect(screen.queryByText("Verification status incomplete")).not.toBeInTheDocument();
  });

  it("distinguishes a discrepancy under review from grace and reports all policies", () => {
    const verification = buildVerification({ reviewState: "under_review" });
    verification.summary.snapshotState = "suspended";
    verification.summary.validAuditorCount = 3;
    verification.summary.capabilities = ["bare_metal", "tee_hardware_attestation"];
    const policy = {
      legacySignedBy: { allOf: ["all-legacy"], anyOf: ["any-legacy"] },
      verification: buildRequirement({
        minTier: "L1",
        auditorMode: "unknown",
        requiredCapabilities: ["confidential_computing", "bare_metal"]
      })
    };
    setup({ policy, verification });
    expect(screen.getByText("Legacy auditor policy · Requires L1 · 1 auditor · Confidential computing, Bare metal")).toBeInTheDocument();
    expect(screen.getByText("Verification under review")).toBeInTheDocument();
    openDetails();
    for (const label of [
      "Placement policy",
      "Current provider facts",
      "All required",
      "Any required",
      "all-legacy",
      "any-legacy",
      "Named auditors",
      "Minimum tier",
      "L1 - Identified",
      "Required capabilities",
      "Minimum auditors",
      "Valid auditors",
      "3",
      "Bare metal, TEE hardware attestation",
      "Provider-signed inventory",
      "Suspended"
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByText(/discrepancy is being reviewed/i)).toBeInTheDocument();
    expect(screen.queryByText("Verification grace active")).not.toBeInTheDocument();
  });

  it("does not infer a tier from missing provider data", () => {
    setup({ policy: buildPolicy({ verification: buildRequirement({ minTier: "L4" }) }) });
    expect(screen.getByText("Not fully evaluated")).toBeInTheDocument();
    openDetails();
    expect(screen.getByText("L4 - Trusted")).toBeInTheDocument();
    expect(screen.getByText(/current verification facts are still syncing/i)).toBeInTheDocument();
    expect(screen.getAllByText("Not evaluated")).toHaveLength(4);
    expect(screen.queryByText("Provider tier is below policy")).not.toBeInTheDocument();
  });

  it.each([
    ["active", "The provider reports an active maintenance window."],
    ["scheduled", "The provider reports an upcoming maintenance window."]
  ] as const)("reports %s maintenance when the record has no times", (maintenanceState, message) => {
    const verification = buildVerification({ maintenanceState });
    verification.summary.snapshotState = "stale";
    setup({ policy: buildPolicy({}), verification });
    openDetails();
    expect(screen.getByText("Stale")).toBeInTheDocument();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it("keeps missing capabilities distinct from an empty capability list", () => {
    const verification = buildVerification({ effectiveTier: "unknown" });
    verification.summary.capabilities = [];
    verification.summary.snapshotState = "not_posted";
    setup({ policy: buildPolicy({}), verification });
    expect(screen.getByText("Not evaluated")).toBeInTheDocument();
    openDetails();
    expect(screen.getByText("None")).toBeInTheDocument();
    expect(screen.getByText("Not posted")).toBeInTheDocument();
  });

  it("opens and closes a provider-only view without implying a placement policy", () => {
    const verification = buildVerification({ effectiveTier: "L0" });
    verification.moduleActive = false;
    verification.summary.capabilities = null;
    verification.summary.validAuditorCount = null;
    setup({ policy: buildPolicy({}), verification });
    openDetails();
    expect(screen.getAllByText("No verification requirement")).toHaveLength(2);
    expect(screen.getAllByText("L0 - Unverified")).toHaveLength(2);
    expect(screen.getAllByText("Not evaluated")).toHaveLength(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Provider verification is not active")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Close", { selector: "button" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the any-of legacy addresses separate when all-of is empty", () => {
    setup({ policy: { legacySignedBy: { allOf: [], anyOf: ["akash1legacy"] }, verification: null } });
    openDetails();
    expect(screen.queryByText("All required")).not.toBeInTheDocument();
    expect(screen.getByText("Any required")).toBeInTheDocument();
    expect(screen.queryByText("No verification requirement")).not.toBeInTheDocument();
    expect(screen.queryByText("Verification status incomplete")).not.toBeInTheDocument();
  });

  it("treats one missing indexed fact as incomplete", () => {
    const verification = buildVerification();
    verification.completeness.snapshot = false;
    setup({ policy: buildPolicy({ verification: buildRequirement() }), verification });
    expect(screen.getByText("Not fully evaluated")).toBeInTheDocument();
    openDetails();
    expect(screen.queryByText("No verification requirement")).not.toBeInTheDocument();
    expect(screen.getByText("Verification status incomplete")).toBeInTheDocument();
  });

  it.each(["active", "scheduled"] as const)("selects the matching %s maintenance record and the correct boundary", status => {
    const verification = buildVerification({ maintenanceStatus: status, maintenanceState: status });
    const record = verification.maintenance[0].record;
    if (!record?.startsAt || !record.expectedEndsAt) throw new Error("Missing maintenance window fixture");
    verification.maintenance.unshift({
      ...verification.maintenance[0],
      status: "closed",
      record: { ...record, startsAt: "2025-01-01T00:00:00Z", expectedEndsAt: "2025-01-02T00:00:00Z" }
    });
    setup({ policy: buildPolicy({}), verification });
    openDetails();
    const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
    const expected =
      status === "active"
        ? "Expected to end " + formatter.format(new Date(record.expectedEndsAt))
        : "Scheduled to start " + formatter.format(new Date(record.startsAt));
    expect(screen.getByText(expected + ".")).toBeInTheDocument();
  });

  function setup(input: { policy: PlacementSecurityPolicy; verification?: ProviderVerificationView | null }) {
    return render(<PlacementVerificationPanel placementName="dcloud" policy={input.policy} verification={input.verification} />);
  }

  function openDetails() {
    fireEvent.click(screen.getByRole("button", { name: "View details" }));
    expect(screen.getByRole("dialog", { name: "Provider verification · dcloud" })).toBeInTheDocument();
  }
});

function buildPolicy(input: { legacy?: boolean; verification?: PlacementVerificationPolicy }): PlacementSecurityPolicy {
  return {
    legacySignedBy: input.legacy ? { allOf: ["akash1legacy"], anyOf: [] } : null,
    verification: input.verification ?? null
  };
}

function buildRequirement(overrides: Partial<PlacementVerificationPolicy> = {}): PlacementVerificationPolicy {
  return {
    minTier: "L2",
    requiredCapabilities: ["persistent_storage"],
    requiredAuditors: ["akash1auditor"],
    auditorMode: "any",
    minAuditorCount: 1,
    ...overrides
  };
}

function buildVerification(
  input: {
    effectiveTier?: ProviderVerificationView["summary"]["effectiveTier"];
    reviewState?: ProviderVerificationView["summary"]["reviewState"];
    maintenanceState?: ProviderVerificationView["summary"]["maintenanceState"];
    maintenanceStatus?: "active" | "scheduled";
    complete?: boolean;
  } = {}
): ProviderVerificationView {
  const complete = input.complete ?? true;
  const maintenanceStatus = input.maintenanceStatus;

  return mock<ProviderVerificationView>({
    provider: "akash1provider",
    moduleActive: true,
    summary: {
      bestAttestedTier: "L2",
      effectiveTier: input.effectiveTier === undefined ? "L2" : input.effectiveTier,
      capabilities: ["persistent_storage"],
      validAttestationCount: 1,
      validAuditorCount: 1,
      validAuditors: ["akash1auditor"],
      snapshotState: "current",
      maintenanceState: input.maintenanceState ?? "none",
      reviewState: input.reviewState ?? "none"
    },
    maintenance: maintenanceStatus
      ? [
          {
            status: maintenanceStatus,
            record: {
              id: "1",
              provider: "akash1provider",
              maintenanceType: "planned",
              startsAt: "2026-08-26T12:00:00.000Z",
              expectedEndsAt: "2026-08-26T14:00:00.000Z",
              openedAt: "2026-08-25T12:00:00.000Z",
              closedAt: null,
              metadataHash: null
            }
          }
        ]
      : [],
    completeness: {
      params: complete,
      attestations: complete,
      graces: complete,
      snapshot: complete,
      bond: complete,
      auditEscrows: complete,
      maintenance: complete,
      discrepancies: complete
    }
  });
}
