import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { ApiProviderList } from "@src/types/provider";
import { allocateReservations, freeGpuCount, isReservationActive, reservationProviderName, reservedGpuCount } from "./reservedDeployments";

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

  describe(allocateReservations.name, () => {
    it("puts a deployment on the reservation of the provider its live GPU lease runs on", () => {
      const other = { ...RESERVATION, id: "reservation-2", providerAddress: "akash1other" };

      expect(allocateReservations([other, RESERVATION], [deployment("1", [lease({ provider: "akash1provider", gpuAmount: 4 })])]).get("1")).toEqual({
        reservation: RESERVATION,
        gpuCount: 4
      });
      expect(allocateReservations([RESERVATION], [deployment("1", [lease({ provider: "akash1provider", state: "reclaiming" })])]).get("1")?.reservation).toBe(
        RESERVATION
      );
    });

    it("leaves out a deployment on another provider, with a closed lease or no lease", () => {
      expect(allocateReservations([RESERVATION], [deployment("1", [lease({ provider: "akash1other" })])]).size).toBe(0);
      expect(allocateReservations([RESERVATION], [deployment("1", [lease({ provider: "akash1provider", state: "closed" })])]).size).toBe(0);
      expect(allocateReservations([RESERVATION], [deployment("1", [])]).size).toBe(0);
    });

    it("leaves out a deployment that also has a live lease on another provider, since that lease still draws from escrow", () => {
      const leases = [lease({ provider: "akash1provider", gpuAmount: 4 }), lease({ provider: "akash1other", gpuAmount: 0 })];
      expect(allocateReservations([RESERVATION], [deployment("1", leases)]).size).toBe(0);
    });

    it("keeps a deployment on the reservation when its lease on another provider is closed", () => {
      const leases = [lease({ provider: "akash1provider", gpuAmount: 4 }), lease({ provider: "akash1other", state: "closed" })];
      expect(allocateReservations([RESERVATION], [deployment("1", leases)]).get("1")?.gpuCount).toBe(4);
    });

    it("leaves out a deployment whose live lease on the reserved provider runs no GPU", () => {
      expect(allocateReservations([RESERVATION], [deployment("1", [lease({ provider: "akash1provider", gpuAmount: 0 })])]).size).toBe(0);
      expect(allocateReservations([RESERVATION], [deployment("1", [lease({ provider: "akash1provider", gpuAmount: undefined })])]).size).toBe(0);
    });

    it("puts a deployment on the reservation only while its GPUs fit in what the earlier deployments left", () => {
      const reservation = { ...RESERVATION, gpuCount: 8 };
      const allocation = allocateReservations(
        [reservation],
        [
          { dseq: "100", leases: [lease({ provider: "akash1provider", gpuAmount: 4 })] },
          { dseq: "20", leases: [lease({ provider: "akash1provider", gpuAmount: 4 })] },
          { dseq: "19", leases: [lease({ provider: "akash1provider", gpuAmount: 4 })] }
        ]
      );

      expect(allocation.get("19")).toEqual({ reservation, gpuCount: 4 });
      expect(allocation.get("20")).toEqual({ reservation, gpuCount: 4 });
      expect(allocation.has("100")).toBe(false);
    });

    it("never puts more GPUs on a reservation than it holds", () => {
      const reservation = { ...RESERVATION, gpuCount: 8 };
      expect(allocateReservations([reservation], [{ dseq: "1", leases: [lease({ provider: "akash1provider", gpuAmount: 16 })] }]).has("1")).toBe(false);
    });

    it("takes a deployment's GPUs from one reservation once, the first with room", () => {
      const first = { ...RESERVATION, gpuCount: 4 };
      const second = { ...RESERVATION, id: "reservation-2", gpuCount: 8 };
      const allocation = allocateReservations(
        [first, second],
        [
          { dseq: "1", leases: [lease({ provider: "akash1provider", gpuAmount: 4 })] },
          { dseq: "2", leases: [lease({ provider: "akash1provider", gpuAmount: 6 })] }
        ]
      );

      expect(allocation.get("1")).toEqual({ reservation: first, gpuCount: 4 });
      expect(allocation.get("2")).toEqual({ reservation: second, gpuCount: 6 });
      expect(freeGpuCount(first, allocation)).toBe(0);
      expect(freeGpuCount(second, allocation)).toBe(2);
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
    it("takes the GPUs of the deployments on the reservation from its count", () => {
      const allocation = allocateReservations(
        [RESERVATION],
        [deployment("1", [lease({ provider: "akash1provider", gpuAmount: 6 })]), deployment("2", [lease({ provider: "akash1provider", gpuAmount: 2 })])]
      );

      expect(freeGpuCount(RESERVATION, allocation)).toBe(24);
      expect(freeGpuCount(RESERVATION, new Map())).toBe(32);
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

    it("names the provider by its address when its uri can't be parsed", () => {
      expect(reservationProviderName([mock<ApiProviderList>({ owner: "akash1provider", hostUri: "not a uri" })], "akash1provider")).toBe("akash1provider");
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

function deployment(dseq: string, leases: ReturnType<typeof lease>[]) {
  return { dseq, leases };
}

function lease(input: { provider: string; state?: string; gpuAmount?: number }) {
  return { state: "active", gpuAmount: 1, ...input };
}
