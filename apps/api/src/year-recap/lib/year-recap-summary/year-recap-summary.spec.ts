import { describe, expect, it } from "vitest";

import { yearRecapWindow } from "../year-recap-window/year-recap-window";
import { type RecapLease, summarizeYearActivity } from "./year-recap-summary";

const GB = 1024 ** 3;

describe(summarizeYearActivity.name, () => {
  it("counts deployments per month and the days they were created on", () => {
    const activity = summarize({
      deploymentsPerDay: [
        { date: "2026-01-05", deployments: 2 },
        { date: "2026-01-20", deployments: 1 },
        { date: "2026-11-30", deployments: 4 }
      ]
    });

    expect(activity).toMatchObject({ deployments: 7, daysDeployed: 3, monthlyDeployments: [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4] });
  });

  it("passes the bid count through", () => {
    expect(summarize({ bids: 12 }).bids).toBe(12);
  });

  it("leaves the lease summary out for someone who never leased", () => {
    expect(summarize({ leases: [] })).not.toHaveProperty("leases");
  });

  it("leaves out a lease that closed before the window opened", () => {
    const activity = summarize({ leases: [lease({ createdAt: "2025-11-01T00:00:00Z", closedAt: "2025-12-31T00:00:00Z" })] });

    expect(activity).not.toHaveProperty("leases");
  });

  it("sums the hours leases ran as compute hours", () => {
    const activity = summarize({
      leases: [
        lease({ createdAt: "2026-03-01T00:00:00Z", closedAt: "2026-03-01T10:00:00Z" }),
        lease({ createdAt: "2026-04-01T00:00:00Z", closedAt: "2026-04-01T02:30:00Z" })
      ]
    });

    expect(activity.leases?.computeHours).toBe(12.5);
  });

  it("counts only the part of a lease that ran inside the window", () => {
    const activity = summarize({ leases: [lease({ createdAt: "2025-12-31T12:00:00Z", closedAt: "2026-01-01T06:00:00Z" })] });

    expect(activity.leases?.computeHours).toBe(6);
  });

  it("runs an open lease to the end of the window", () => {
    const activity = summarize({ leases: [lease({ createdAt: "2026-11-30T00:00:00Z", closedAt: null })] });

    expect(activity.leases?.computeHours).toBe(24);
  });

  it("stops a lease that outlived the window at the window's end", () => {
    const activity = summarize({ leases: [lease({ createdAt: "2026-11-30T00:00:00Z", closedAt: "2026-12-15T00:00:00Z" })] });

    expect(activity.leases?.computeHours).toBe(24);
  });

  it("measures the longest-running deployment from its first lease opening to its last one closing, in whole days", () => {
    const activity = summarize({
      leases: [
        lease({ dseq: "1", createdAt: "2026-02-01T00:00:00Z", closedAt: "2026-02-03T00:00:00Z" }),
        lease({ dseq: "1", createdAt: "2026-02-03T00:00:00Z", closedAt: "2026-02-11T18:00:00Z" }),
        lease({ dseq: "2", createdAt: "2026-05-01T00:00:00Z", closedAt: "2026-05-04T00:00:00Z" })
      ]
    });

    expect(activity.leases?.longestRunningDays).toBe(10);
  });

  it("extends a deployment's run backwards when a later-listed lease opened earlier", () => {
    const activity = summarize({
      leases: [
        lease({ dseq: "1", createdAt: "2026-02-05T00:00:00Z", closedAt: "2026-02-06T00:00:00Z" }),
        lease({ dseq: "1", createdAt: "2026-02-01T00:00:00Z", closedAt: "2026-02-02T00:00:00Z" })
      ]
    });

    expect(activity.leases?.longestRunningDays).toBe(5);
  });

  it("counts distinct providers and orders countries by the hours leased there", () => {
    const activity = summarize({
      leases: [
        lease({ providerAddress: "akash1a", country: "Germany", createdAt: "2026-03-01T00:00:00Z", closedAt: "2026-03-01T05:00:00Z" }),
        lease({ providerAddress: "akash1b", country: "Canada", createdAt: "2026-03-01T00:00:00Z", closedAt: "2026-03-01T04:00:00Z" }),
        lease({ providerAddress: "akash1b", country: "Canada", createdAt: "2026-03-02T00:00:00Z", closedAt: "2026-03-02T04:00:00Z" }),
        lease({ providerAddress: "akash1c", country: null, createdAt: "2026-03-01T00:00:00Z", closedAt: "2026-03-09T00:00:00Z" })
      ]
    });

    expect(activity.leases).toMatchObject({ providers: 3, countries: ["Canada", "Germany"] });
  });

  it("reports the lease with the most CPU as the biggest deployment, breaking a tie on memory", () => {
    const activity = summarize({
      leases: [
        lease({ cpuUnits: 4000, memoryBytes: 64 * GB, storageBytes: 1 * GB }),
        lease({ cpuUnits: 16000, memoryBytes: 8 * GB, storageBytes: 2 * GB }),
        lease({ cpuUnits: 16000, memoryBytes: 32 * GB, storageBytes: 3 * GB })
      ]
    });

    expect(activity.leases?.biggest).toEqual({ cpuUnits: 16000, memoryBytes: 32 * GB, storageBytes: 3 * GB });
  });

  it("leaves the gpu summary out when no lease held a gpu", () => {
    expect(summarize({ leases: [lease({ gpuUnits: 0 })] }).leases).not.toHaveProperty("gpu");
  });

  it("weighs gpu hours by the gpus a lease held and ranks models by them", () => {
    const activity = summarize({
      leases: [
        lease({ gpuUnits: 1, gpuModels: ["a100"], createdAt: "2026-03-01T00:00:00Z", closedAt: "2026-03-01T10:00:00Z" }),
        lease({ gpuUnits: 4, gpuModels: ["h100"], createdAt: "2026-04-01T00:00:00Z", closedAt: "2026-04-01T05:00:00Z" }),
        lease({ gpuUnits: 1, gpuModels: ["a100"], createdAt: "2026-05-01T00:00:00Z", closedAt: "2026-05-01T05:00:00Z" }),
        lease({ gpuUnits: 0, createdAt: "2026-06-01T00:00:00Z", closedAt: "2026-06-11T00:00:00Z" })
      ]
    });

    expect(activity.leases?.gpu).toMatchObject({ gpuHours: 35, models: ["h100", "a100"] });
  });

  it("reports the most gpus held at one moment across overlapping leases", () => {
    const activity = summarize({
      leases: [
        lease({ gpuUnits: 2, createdAt: "2026-03-01T00:00:00Z", closedAt: "2026-03-03T00:00:00Z" }),
        lease({ gpuUnits: 3, createdAt: "2026-03-02T00:00:00Z", closedAt: "2026-03-04T00:00:00Z" }),
        lease({ gpuUnits: 4, createdAt: "2026-06-01T00:00:00Z", closedAt: "2026-06-02T00:00:00Z" })
      ]
    });

    expect(activity.leases?.gpu?.maxAtOnce).toBe(5);
  });

  it("frees a closing lease's gpus before counting one that opens at the same instant", () => {
    const activity = summarize({
      leases: [
        lease({ gpuUnits: 2, createdAt: "2026-03-01T00:00:00Z", closedAt: "2026-03-02T00:00:00Z" }),
        lease({ gpuUnits: 2, createdAt: "2026-03-02T00:00:00Z", closedAt: "2026-03-03T00:00:00Z" })
      ]
    });

    expect(activity.leases?.gpu?.maxAtOnce).toBe(2);
  });

  function summarize(input: { deploymentsPerDay?: { date: string; deployments: number }[]; bids?: number; leases?: RecapLease[] }) {
    return summarizeYearActivity({
      window: yearRecapWindow(2026),
      deploymentsPerDay: input.deploymentsPerDay ?? [{ date: "2026-03-01", deployments: 1 }],
      bids: input.bids ?? 0,
      leases: input.leases ?? []
    });
  }

  function lease(overrides: Partial<Omit<RecapLease, "createdAt" | "closedAt">> & { createdAt?: string; closedAt?: string | null } = {}): RecapLease {
    return {
      dseq: "100",
      providerAddress: "akash1provider",
      country: "United States",
      cpuUnits: 1000,
      gpuUnits: 0,
      memoryBytes: GB,
      storageBytes: GB,
      gpuModels: [],
      ...overrides,
      createdAt: new Date(overrides.createdAt ?? "2026-03-01T00:00:00Z"),
      closedAt: overrides.closedAt === null ? null : new Date(overrides.closedAt ?? "2026-03-02T00:00:00Z")
    };
  }
});
