import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { ApiProviderList } from "@src/types/provider";
import type { AllocatedDeployment } from "./reservedDeployments";
import {
  allocateReservations,
  freeGpuCount,
  hasUnrecordedReservedGpus,
  isReservationActive,
  reservationProviderName,
  reservedGpuCount
} from "./reservedDeployments";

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

    it("starts at the first millisecond of its first day and ends after the last millisecond of its last", () => {
      const reservation = { startsAt: "2026-12-01T00:00:00.000Z", endsAt: "2026-12-18T00:00:00.000Z" };

      expect(isReservationActive(reservation, new Date("2026-11-30T23:59:59.999Z"))).toBe(false);
      expect(isReservationActive(reservation, new Date("2026-12-01T00:00:00.000Z"))).toBe(true);
      expect(isReservationActive(reservation, new Date("2026-12-18T23:59:59.999Z"))).toBe(true);
      expect(isReservationActive(reservation, new Date("2026-12-19T00:00:00.000Z"))).toBe(false);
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

    it("leaves out a deployment whose GPUs on the reserved provider are another model, or not recorded", () => {
      expect(allocateReservations([RESERVATION], [deployment("1", [lease({ provider: "akash1provider", gpuAmount: 4, model: "a100" })])]).size).toBe(0);
      const unrecorded = { ...lease({ provider: "akash1provider", gpuAmount: 4 }), offeredGpus: undefined };
      expect(allocateReservations([RESERVATION], [deployment("1", [unrecorded])]).size).toBe(0);
    });

    it("leaves out a deployment that holds a GPU of another model beside the reserved ones on the provider", () => {
      const mixed = {
        ...lease({ provider: "akash1provider", gpuAmount: 6 }),
        offeredGpus: { gpus: [gpu("h100", 4), gpu("a100", 2)], recordedAt: "2026-12-01T00:00:00.000Z" }
      };
      expect(allocateReservations([RESERVATION], [deployment("1", [mixed])]).size).toBe(0);
      expect(reservedGpuCount(RESERVATION, [mixed])).toBe(4);
    });

    it("matches the model by its key or its label, whatever the case, and prefers what the probe saw when it accounts for every GPU", () => {
      const detected = {
        ...lease({ provider: "akash1provider", gpuAmount: 2, model: "a100" }),
        detectedGpus: {
          services: [{ service: "web", gpus: [{ vendor: "nvidia", model: null, displayName: "h100", memoryMb: 81920, interface: null, count: 2 }] }],
          driverVersion: null,
          detectedAt: "2026-12-01"
        }
      };
      expect(reservedGpuCount({ ...RESERVATION, gpuModel: " H100 " }, [detected])).toBe(2);
      expect(reservedGpuCount({ ...RESERVATION, gpuModel: "h100" }, [lease({ provider: "akash1provider", gpuAmount: 3 })])).toBe(3);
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

  describe(hasUnrecordedReservedGpus.name, () => {
    it("is true when a live GPU lease on a reserved provider has no recorded GPUs", () => {
      const unrecorded = { ...lease({ provider: "akash1provider", gpuAmount: 4 }), offeredGpus: undefined };
      expect(hasUnrecordedReservedGpus([RESERVATION], [deployment("1", [lease({ provider: "akash1provider" })]), deployment("2", [unrecorded])])).toBe(true);
    });

    it("is false for recorded GPUs, closed or GPU-less leases, or leases on other providers", () => {
      const unrecorded = (input: { provider: string; state?: string; gpuAmount?: number }) => ({ ...lease(input), offeredGpus: undefined });
      const deployments = [
        deployment("1", [lease({ provider: "akash1provider", gpuAmount: 4 })]),
        deployment("2", [unrecorded({ provider: "akash1provider", gpuAmount: 4, state: "closed" })]),
        deployment("3", [unrecorded({ provider: "akash1provider", gpuAmount: 0 })]),
        deployment("4", [unrecorded({ provider: "akash1other", gpuAmount: 4 })])
      ];

      expect(hasUnrecordedReservedGpus([RESERVATION], deployments)).toBe(false);
      expect(hasUnrecordedReservedGpus([], [deployment("5", [unrecorded({ provider: "akash1provider", gpuAmount: 4 })])])).toBe(false);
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

function gpu(model: string, count: number) {
  return { vendor: "nvidia", model, displayName: model.toUpperCase(), ram: null, interface: null, count };
}

function deployment(dseq: string, leases: AllocatedDeployment["leases"]) {
  return { dseq, leases };
}

function lease(input: { provider: string; state?: string; gpuAmount?: number; model?: string }) {
  const gpuAmount = "gpuAmount" in input ? input.gpuAmount : 1;
  const model = input.model ?? "h100";
  const gpus = gpuAmount ? [{ vendor: "nvidia", model, displayName: model.toUpperCase(), ram: null, interface: null, count: gpuAmount }] : [];
  return { provider: input.provider, state: input.state ?? "active", gpuAmount, offeredGpus: { gpus, recordedAt: "2026-12-01T00:00:00.000Z" } };
}
