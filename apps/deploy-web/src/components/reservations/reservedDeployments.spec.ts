import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { ApiProviderList } from "@src/types/provider";
import { describeGpus, freeGpuCount, isReservationActive, reservationOfDeployment, reservationProviderName, reservedGpuCount } from "./reservedDeployments";

describe("reservedDeployments", () => {
  describe(isReservationActive.name, () => {
    it("is active from its first day through its last", () => {
      expect(isReservationActive({ startsAt: "2026-12-18", endsAt: "2027-12-31" }, new Date("2026-12-18T00:00:00.000Z"))).toBe(true);
      expect(isReservationActive({ startsAt: "2026-01-01", endsAt: "2026-12-18" }, new Date("2026-12-18T23:59:59.000Z"))).toBe(true);
    });

    it("is not active before it starts or once it has ended", () => {
      expect(isReservationActive({ startsAt: "2026-12-19", endsAt: "2027-12-31" }, NOW)).toBe(false);
      expect(isReservationActive({ startsAt: "2026-01-01", endsAt: "2026-12-17" }, NOW)).toBe(false);
    });
  });

  describe(reservationOfDeployment.name, () => {
    it("finds the active reservation on the provider of a live lease", () => {
      const other = { ...RESERVATION, id: "reservation-2", providerAddress: "akash1other" };

      expect(reservationOfDeployment([other, RESERVATION], [lease({ provider: "akash1provider" })], NOW)).toBe(RESERVATION);
      expect(reservationOfDeployment([RESERVATION], [lease({ provider: "akash1provider", state: "reclaiming" })], NOW)).toBe(RESERVATION);
    });

    it("finds none for another provider, a closed lease, no lease or a reservation that is not active", () => {
      expect(reservationOfDeployment([RESERVATION], [lease({ provider: "akash1other" })], NOW)).toBeUndefined();
      expect(reservationOfDeployment([RESERVATION], [lease({ provider: "akash1provider", state: "closed" })], NOW)).toBeUndefined();
      expect(reservationOfDeployment([RESERVATION], [], NOW)).toBeUndefined();
      expect(reservationOfDeployment([{ ...RESERVATION, startsAt: "2027-01-01" }], [lease({ provider: "akash1provider" })], NOW)).toBeUndefined();
    });

    it("finds none for a live lease on the reservation's provider that runs no GPU", () => {
      expect(reservationOfDeployment([RESERVATION], [lease({ provider: "akash1provider", gpuAmount: 0 })], NOW)).toBeUndefined();
      expect(reservationOfDeployment([RESERVATION], [lease({ provider: "akash1provider", gpuAmount: undefined })], NOW)).toBeUndefined();
    });
  });

  describe(reservedGpuCount.name, () => {
    it("adds the GPUs of the live leases on the reservation's provider only", () => {
      const leases = [
        lease({ provider: "akash1provider", gpuAmount: 4 }),
        lease({ provider: "akash1provider", gpuAmount: 2 }),
        lease({ provider: "akash1provider", gpuAmount: 8, state: "closed" }),
        lease({ provider: "akash1other", gpuAmount: 8 }),
        lease({ provider: "akash1provider", gpuAmount: undefined })
      ];

      expect(reservedGpuCount(RESERVATION, leases)).toBe(6);
    });
  });

  describe(freeGpuCount.name, () => {
    it("takes the GPUs in use across deployments from the reserved count", () => {
      expect(freeGpuCount(RESERVATION, [[lease({ provider: "akash1provider", gpuAmount: 6 })], [lease({ provider: "akash1provider", gpuAmount: 2 })]])).toBe(
        24
      );
      expect(freeGpuCount(RESERVATION, [])).toBe(32);
    });

    it("never goes below zero", () => {
      expect(freeGpuCount(RESERVATION, [[lease({ provider: "akash1provider", gpuAmount: 40 })]])).toBe(0);
    });
  });

  describe(describeGpus.name, () => {
    it("names one GPU in the singular and any other count in the plural", () => {
      expect(describeGpus(1, "H100")).toBe("1 H100");
      expect(describeGpus(6, "H100")).toBe("6 H100s");
      expect(describeGpus(0, "H100")).toBe("0 H100s");
    });
  });

  describe(reservationProviderName.name, () => {
    it("names the provider by the host of its uri, else by its address", () => {
      const providers = [mock<ApiProviderList>({ owner: "akash1provider", hostUri: "https://provider.example.com:8443" })];

      expect(reservationProviderName(providers, "akash1provider")).toBe("provider.example.com");
      expect(reservationProviderName(providers, "akash1other")).toBe("akash1other");
      expect(reservationProviderName([mock<ApiProviderList>({ owner: "akash1provider", hostUri: "" })], "akash1provider")).toBe("akash1provider");
      expect(reservationProviderName(undefined, "akash1provider")).toBe("akash1provider");
    });
  });
});

const NOW = new Date("2026-12-18T12:00:00.000Z");

const RESERVATION: TeamReservation = {
  id: "reservation-1",
  providerAddress: "akash1provider",
  gpuModel: "H100",
  gpuCount: 32,
  startsAt: "2026-01-01",
  endsAt: "2027-12-31",
  monthlyFeeCents: 100
};

function lease(input: { provider: string; state?: string; gpuAmount?: number }) {
  return { state: "active", gpuAmount: 1, ...input };
}
