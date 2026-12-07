import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { DeploymentGroup, LeaseDto } from "@src/types/deployment";
import {
  classifyLeaseCloseReason,
  closeReasonOf,
  getClosedLeaseLabel,
  getClosedLeaseSummaryLabel,
  getLeaseCloseReasonLabel,
  getNearestReclamationDeadline,
  getReclamationDeadline,
  isClosedByOwner,
  isProviderReclaimed,
  isReclaiming,
  parseReclamationWindowSeconds
} from "./reclamationUtils";

describe("reclamationUtils", () => {
  describe("classifyLeaseCloseReason", () => {
    it("returns 'unknown' when reason is missing", () => {
      expect(classifyLeaseCloseReason(undefined)).toBe("unknown");
      expect(classifyLeaseCloseReason("")).toBe("unknown");
    });

    it("classifies the invalid zero reason as 'unknown'", () => {
      expect(classifyLeaseCloseReason("0")).toBe("unknown");
      expect(classifyLeaseCloseReason("lease_closed_invalid")).toBe("unknown");
    });

    it("classifies owner range (1..9999) as 'tenant'", () => {
      expect(classifyLeaseCloseReason("1")).toBe("tenant");
      expect(classifyLeaseCloseReason("9999")).toBe("tenant");
      expect(classifyLeaseCloseReason("lease_closed_owner")).toBe("tenant");
    });

    it("classifies provider range (10000..19999) as 'provider'", () => {
      expect(classifyLeaseCloseReason("10000")).toBe("provider");
      expect(classifyLeaseCloseReason("19999")).toBe("provider");
      expect(classifyLeaseCloseReason("lease_closed_reason_unstable")).toBe("provider");
      expect(classifyLeaseCloseReason("lease_closed_reason_manifest_timeout")).toBe("provider");
    });

    it("classifies network range (20000..29999) as 'network'", () => {
      expect(classifyLeaseCloseReason("20000")).toBe("network");
      expect(classifyLeaseCloseReason("lease_closed_reason_insufficient_funds")).toBe("network");
    });

    it("returns 'unknown' for UNRECOGNIZED / unmapped names", () => {
      expect(classifyLeaseCloseReason("-1")).toBe("unknown");
      expect(classifyLeaseCloseReason("UNRECOGNIZED")).toBe("unknown");
      expect(classifyLeaseCloseReason("not_a_real_reason")).toBe("unknown");
    });
  });

  describe(closeReasonOf.name, () => {
    it.each([
      { groupState: "closed", expected: "lease_closed_owner" },
      { groupState: "insufficient_funds", expected: "lease_closed_reason_insufficient_funds" },
      { groupState: "paused", expected: "lease_closed_reason_unspecified" },
      { groupState: "open", expected: "lease_closed_reason_unspecified" }
    ])("reads an unspecified close whose group ended $groupState as $expected", ({ groupState, expected }) => {
      expect(closeReasonOf(closedLease({ reason: "lease_closed_reason_unspecified", groupState }))).toBe(expected);
    });

    it("reads the reclamation's unspecified reason by the group's state when the lease carries none of its own", () => {
      expect(
        closeReasonOf({ state: "closed", reclamation: { reason: "lease_closed_reason_unspecified" }, group: mock<DeploymentGroup>({ state: "closed" }) })
      ).toBe("lease_closed_owner");
    });

    it("keeps the unspecified reason of a lease its provider started reclaiming, even once the group closed", () => {
      const lease = closedLease({ reason: "lease_closed_reason_unspecified", groupState: "closed", reclamationStartedAt: "1700000000" });

      expect(closeReasonOf(lease)).toBe("lease_closed_reason_unspecified");
    });

    it.each(["lease_closed_reason_unstable", "lease_closed_owner", undefined])("keeps the %s reason whatever the group's state", reason => {
      expect(closeReasonOf(closedLease({ reason, groupState: "closed" }))).toBe(reason);
    });

    it("keeps the unspecified reason of a lease whose group is unknown", () => {
      expect(closeReasonOf({ state: "closed", reason: "lease_closed_reason_unspecified" })).toBe("lease_closed_reason_unspecified");
    });

    function closedLease(input: { reason?: string; groupState: string; reclamationStartedAt?: string }) {
      return {
        state: "closed",
        reason: input.reason,
        reclamation: { startedAt: input.reclamationStartedAt },
        group: mock<DeploymentGroup>({ state: input.groupState })
      };
    }
  });

  describe("getLeaseCloseReasonLabel", () => {
    it("returns distinct copy for each bucket", () => {
      expect(getLeaseCloseReasonLabel("lease_closed_owner")).toBe("Closed by you");
      expect(getLeaseCloseReasonLabel("lease_closed_reason_unstable")).toBe("Closed by provider (workloads unstable)");
      expect(getLeaseCloseReasonLabel("lease_closed_reason_decommission")).toBe("Closed by provider (decommissioned)");
      expect(getLeaseCloseReasonLabel("lease_closed_reason_unspecified")).toBe("Closed by provider");
      expect(getLeaseCloseReasonLabel("lease_closed_reason_manifest_timeout")).toBe("Closed by provider (manifest timeout)");
      expect(getLeaseCloseReasonLabel("lease_closed_reason_insufficient_funds")).toBe("Closed (insufficient funds)");
      expect(getLeaseCloseReasonLabel(undefined)).toBe("Closed");
    });

    it("never returns a raw enum name", () => {
      expect(getLeaseCloseReasonLabel("lease_closed_reason_unstable")).not.toMatch(/lease_closed/);
    });
  });

  describe("getClosedLeaseLabel", () => {
    it("returns the specific provider reason for a reclaimed lease", () => {
      expect(getClosedLeaseLabel(createClosedLease({ reason: "lease_closed_reason_unstable" }))).toBe("Closed by provider (workloads unstable)");
    });

    it("returns 'Closed by provider' for a reclaimed (paused) lease whose reason did not classify", () => {
      expect(getClosedLeaseLabel(createClosedLease({ reason: undefined, groupState: "paused" }))).toBe("Closed by provider");
    });

    it("returns tenant copy for a self-closed lease", () => {
      expect(getClosedLeaseLabel(createClosedLease({ reason: "lease_closed_owner" }))).toBe("Closed by you");
    });

    it("reads an unspecified close whose group closed as the owner's", () => {
      expect(getClosedLeaseLabel(createClosedLease({ reason: "lease_closed_reason_unspecified", groupState: "closed" }))).toBe("Closed by you");
    });

    it("reads an unspecified close whose group the provider paused as the provider's", () => {
      expect(getClosedLeaseLabel(createClosedLease({ reason: "lease_closed_reason_unspecified", groupState: "paused" }))).toBe("Closed by provider");
    });

    it("returns a generic label for an unknown reason with no reclamation evidence", () => {
      expect(getClosedLeaseLabel(createClosedLease({ reason: undefined }))).toBe("Closed");
    });

    function createClosedLease(overrides: { reason?: string; groupState?: string }) {
      return mock<LeaseDto>({
        state: "closed",
        reason: overrides.reason,
        group: mock<DeploymentGroup>({ state: overrides.groupState ?? "open" })
      });
    }
  });

  describe(isClosedByOwner.name, () => {
    it.each([
      { reason: "lease_closed_owner", case: "by name" },
      { reason: "1", case: "by number" }
    ])("reads a lease whose close reason names its owner $case as closed by its owner", ({ reason }) => {
      expect(isClosedByOwner({ state: "closed", reason })).toBe(true);
    });

    it("reads the reclamation's reason when the lease carries none of its own", () => {
      expect(isClosedByOwner({ state: "closed", reclamation: { reason: "lease_closed_owner" } })).toBe(true);
    });

    it("reads an unspecified close whose group closed as closed by its owner", () => {
      expect(isClosedByOwner({ state: "closed", reason: "lease_closed_reason_unspecified", group: mock<DeploymentGroup>({ state: "closed" }) })).toBe(true);
    });

    it.each(["lease_closed_reason_unstable", "lease_closed_reason_insufficient_funds", "9999", undefined])(
      "does not read a lease closed for %s as closed by its owner",
      reason => {
        expect(isClosedByOwner({ state: "closed", reason })).toBe(false);
      }
    );
  });

  describe("getClosedLeaseSummaryLabel", () => {
    it("drops the parenthetical detail from a provider reason", () => {
      expect(getClosedLeaseSummaryLabel(createClosedLease({ reason: "lease_closed_reason_unstable" }))).toBe("Closed by provider");
      expect(getClosedLeaseSummaryLabel(createClosedLease({ reason: "lease_closed_reason_decommission" }))).toBe("Closed by provider");
    });

    it("summarises an insufficient funds close as 'Out of funds'", () => {
      expect(getClosedLeaseSummaryLabel(createClosedLease({ reason: "lease_closed_reason_insufficient_funds" }))).toBe("Out of funds");
    });

    it("summarises an unspecified close whose group ran out of funds as 'Out of funds'", () => {
      expect(getClosedLeaseSummaryLabel(createClosedLease({ reason: "lease_closed_reason_unspecified", groupState: "insufficient_funds" }))).toBe(
        "Out of funds"
      );
    });

    it("returns tenant copy for a self-closed lease", () => {
      expect(getClosedLeaseSummaryLabel(createClosedLease({ reason: "lease_closed_owner" }))).toBe("Closed by you");
    });

    it("returns 'Closed by provider' for a reclaimed (paused) lease whose reason did not classify", () => {
      expect(getClosedLeaseSummaryLabel(createClosedLease({ reason: undefined, groupState: "paused" }))).toBe("Closed by provider");
    });

    it("returns a generic label for an unknown reason with no reclamation evidence", () => {
      expect(getClosedLeaseSummaryLabel(createClosedLease({ reason: undefined }))).toBe("Closed");
    });

    it("never claims more than the full label does for a reason with no copy of its own", () => {
      expect(getClosedLeaseSummaryLabel(createClosedLease({ reason: "9999" }))).toBe(getClosedLeaseLabel(createClosedLease({ reason: "9999" })));
      expect(getClosedLeaseSummaryLabel(createClosedLease({ reason: "29999" }))).toBe(getClosedLeaseLabel(createClosedLease({ reason: "29999" })));
    });

    it("reads a lease that carries no reclamation at all", () => {
      expect(getClosedLeaseSummaryLabel({ state: "closed", reason: "lease_closed_owner" })).toBe("Closed by you");
    });

    function createClosedLease(overrides: { reason?: string; groupState?: string }) {
      return mock<LeaseDto>({
        state: "closed",
        reason: overrides.reason,
        group: mock<DeploymentGroup>({ state: overrides.groupState ?? "open" })
      });
    }
  });

  describe("parseReclamationWindowSeconds", () => {
    it("parses a REST Duration string to seconds", () => {
      expect(parseReclamationWindowSeconds("86400s")).toBe(86400);
    });

    it("tolerates a bare seconds count without the trailing 's'", () => {
      expect(parseReclamationWindowSeconds("3600")).toBe(3600);
    });

    it("returns null when the window is absent or empty", () => {
      expect(parseReclamationWindowSeconds(undefined)).toBeNull();
      expect(parseReclamationWindowSeconds("")).toBeNull();
    });

    it("returns null for a non-positive or unparseable window", () => {
      expect(parseReclamationWindowSeconds("0s")).toBeNull();
      expect(parseReclamationWindowSeconds("-100s")).toBeNull();
      expect(parseReclamationWindowSeconds("abc")).toBeNull();
    });
  });

  describe("getReclamationDeadline", () => {
    it("converts unix seconds to a Date", () => {
      const lease = createLease({ reclamation: { deadline: 1_700_000_000 } });
      expect(getReclamationDeadline(lease)).toEqual(new Date(1_700_000_000 * 1000));
    });

    it("returns null when reclamation is absent", () => {
      expect(getReclamationDeadline(createLease())).toBeNull();
    });

    it("returns null for a 0 / NaN / non-finite deadline", () => {
      expect(getReclamationDeadline(createLease({ reclamation: { deadline: 0 } }))).toBeNull();
      expect(getReclamationDeadline(createLease({ reclamation: { deadline: NaN } }))).toBeNull();
      expect(getReclamationDeadline(createLease({ reclamation: { deadline: Infinity } }))).toBeNull();
      expect(getReclamationDeadline(createLease({ reclamation: { deadline: -Infinity } }))).toBeNull();
    });
  });

  describe("isReclaiming", () => {
    it("is true only for the reclaiming state", () => {
      expect(isReclaiming(createLease({ state: "reclaiming" }))).toBe(true);
      expect(isReclaiming(createLease({ state: "active" }))).toBe(false);
      expect(isReclaiming(createLease({ state: "closed" }))).toBe(false);
    });
  });

  describe("isProviderReclaimed", () => {
    it("is true for a closed lease with reclamation evidence (startedAt > 0)", () => {
      expect(isProviderReclaimed(createLease({ state: "closed", reclamation: { startedAt: "1700000000" } }))).toBe(true);
    });

    it("is true for a closed lease whose group is paused", () => {
      expect(isProviderReclaimed(createLease({ state: "closed", groupState: "paused" }))).toBe(true);
    });

    it("is false for a tenant-closed lease with no reclamation evidence", () => {
      expect(isProviderReclaimed(createLease({ state: "closed", reason: "lease_closed_owner" }))).toBe(false);
    });

    it("is false on a bare provider-reason close with no reclamation evidence", () => {
      expect(isProviderReclaimed(createLease({ state: "closed", reason: "lease_closed_reason_unstable" }))).toBe(false);
    });

    it("is false while the lease is still in the live reclaiming grace period", () => {
      expect(isProviderReclaimed(createLease({ state: "reclaiming", reclamation: { startedAt: "1700000000" } }))).toBe(false);
    });
  });

  describe("getNearestReclamationDeadline", () => {
    it("returns the soonest deadline among several reclaiming leases", () => {
      const nearest = getNearestReclamationDeadline([
        reclaimingLeaseWithDeadline(3_000),
        reclaimingLeaseWithDeadline(1_000),
        reclaimingLeaseWithDeadline(2_000)
      ]);

      expect(nearest).toEqual(new Date(1_000_000));
    });

    it("keeps the single deadline when only one lease is reclaiming", () => {
      const nearest = getNearestReclamationDeadline([reclaimingLeaseWithDeadline(2_000)]);

      expect(nearest).toEqual(new Date(2_000_000));
    });

    it("ignores a lease that is not being reclaimed, however soon its deadline reads", () => {
      const nearest = getNearestReclamationDeadline([createLease({ state: "active", reclamation: { deadline: 1 } }), reclaimingLeaseWithDeadline(2_000)]);

      expect(nearest).toEqual(new Date(2_000_000));
    });

    it("ignores a reclaiming lease whose deadline the chain has not published", () => {
      const nearest = getNearestReclamationDeadline([createLease({ state: "reclaiming" }), reclaimingLeaseWithDeadline(2_000)]);

      expect(nearest).toEqual(new Date(2_000_000));
    });

    it("returns null when no lease is being reclaimed", () => {
      expect(getNearestReclamationDeadline([createLease({ state: "active" })])).toBeNull();
    });

    it("returns null when every reclaiming lease is missing a deadline", () => {
      expect(getNearestReclamationDeadline([createLease({ state: "reclaiming" })])).toBeNull();
    });

    it("returns null for a deployment whose leases have not loaded", () => {
      expect(getNearestReclamationDeadline(undefined)).toBeNull();
      expect(getNearestReclamationDeadline(null)).toBeNull();
      expect(getNearestReclamationDeadline([])).toBeNull();
    });
  });

  function reclaimingLeaseWithDeadline(deadline: number): LeaseDto {
    return createLease({ state: "reclaiming", reclamation: { deadline } });
  }

  function createLease(
    overrides: {
      state?: string;
      reason?: string;
      groupState?: string;
      reclamation?: LeaseDto["reclamation"];
    } = {}
  ): LeaseDto {
    return {
      id: "1",
      owner: "owner1",
      provider: "provider1",
      dseq: "1",
      gseq: 1,
      oseq: 1,
      state: overrides.state ?? "active",
      price: { denom: "uakt", amount: "100" },
      cpuAmount: 0,
      gpuAmount: 0,
      memoryAmount: 0,
      storageAmount: 0,
      reason: overrides.reason,
      reclamation: overrides.reclamation,
      group: { state: overrides.groupState ?? "open" } as DeploymentGroup
    } as LeaseDto;
  }
});
