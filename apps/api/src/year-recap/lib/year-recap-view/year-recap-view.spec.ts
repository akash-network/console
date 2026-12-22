import { describe, expect, it } from "vitest";

import type { YearRecapActivity, YearRecapLeaseSummary } from "../year-recap-summary/year-recap-summary";
import { yearRecapWindow } from "../year-recap-window/year-recap-window";
import { buildYearRecapView, type YearRecapViewInput } from "./year-recap-view";

const GB = 1024 ** 3;
const MB = 1024 ** 2;

describe(buildYearRecapView.name, () => {
  it("heads the email with the year, the window it covers and the deployment count", () => {
    const view = build({ activity: { deployments: 18432 } });

    expect(view).toMatchObject({ year: 2026, windowLabel: "Jan 1 – Nov 30, 2026", deployments: "18,432" });
  });

  it("greets a person with a username by it", () => {
    expect(build({ user: { name: "alex" } }).greeting).toBe("Hi alex, here's your year.");
  });

  it("greets a person without a username without a name", () => {
    expect(build({ user: { name: null } }).greeting).toBe("Here's your year.");
  });

  describe("rank", () => {
    it.each([
      [0.2, 1],
      [1, 1],
      [1.1, 5],
      [12, 15],
      [26, 30],
      [31, 40],
      [50, 50]
    ])("rounds a top %s%% standing up to the top %s%% bucket", (topPercent, bucket) => {
      expect(build({ community: { topPercent } }).topPercent).toBe(bucket);
    });

    it("says nothing about rank for the lower half of builders", () => {
      expect(build({ community: { topPercent: 50.1 } })).toMatchObject({ topPercent: undefined });
    });
  });

  describe("months", () => {
    it("scales the bars to the busiest month, which alone is highlighted, and keeps a stub for an empty month", () => {
      const view = build({ activity: { monthlyDeployments: [0, 10, 5, 0, 0, 0, 0, 0, 0, 0, 1] } });

      expect(view.months.map(month => month.heightPx)).toEqual([3, 92, 46, 3, 3, 3, 3, 3, 3, 3, 9]);
      expect(view.months.map(month => month.isBusiest)).toEqual([false, true, false, false, false, false, false, false, false, false, false]);
      expect(view.months.map(month => month.letter).join("")).toBe("JFMAMJJASON");
    });

    it("names the busiest month with its count", () => {
      expect(build({ activity: { monthlyDeployments: [4, 6, 3, 8, 5, 2, 7, 9, 14, 41, 22] } }).busiestMonth).toBe("October, 41 deployments");
    });

    it("writes a single deployment in the singular", () => {
      expect(build({ activity: { monthlyDeployments: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0] } }).busiestMonth).toBe("March, 1 deployment");
    });
  });

  describe("stats", () => {
    it("shows days deployed, longest-running deployment, compute hours and bids for an active builder", () => {
      const view = build({ activity: { daysDeployed: 38, bids: 214, leases: leases({ longestRunningDays: 94, computeHours: 1840.4 }) } });

      expect(view.stats).toEqual([
        { value: "38", label: "Days you deployed" },
        { value: "94", unit: "days", label: "Longest-running deployment" },
        { value: "1,840", unit: "h", label: "Compute hours" },
        { value: "214", label: "Bids from providers" }
      ]);
    });

    it("shows days deployed from three days up", () => {
      expect(build({ activity: { daysDeployed: 3 } }).stats[0]).toEqual({ value: "3", label: "Days you deployed" });
    });

    it("swaps days deployed for member since below three days", () => {
      const view = build({ user: { memberSince: new Date("2026-03-14T00:00:00Z") }, activity: { daysDeployed: 2 } });

      expect(view.stats[0]).toEqual({ value: "Mar 2026", label: "Member since" });
      expect(view.stats.filter(stat => stat.label === "Member since")).toHaveLength(1);
    });

    it("fills a free slot with member since for a builder who never leased", () => {
      const view = build({ user: { memberSince: new Date("2024-12-31T23:00:00Z") }, activity: { daysDeployed: 5, bids: 9, leases: undefined } });

      expect(view.stats).toEqual([
        { value: "5", label: "Days you deployed" },
        { value: "9", label: "Bids from providers" },
        { value: "Dec 2024", label: "Member since" }
      ]);
    });

    it("never shows more than four stats", () => {
      const view = build({ user: { memberSince: new Date("2024-01-01T00:00:00Z") }, activity: { daysDeployed: 38, bids: 214, leases: leases() } });

      expect(view.stats.map(stat => stat.label)).not.toContain("Member since");
      expect(view.stats).toHaveLength(4);
    });

    it("drops a deployment that ran under two days, under half an hour of compute and zero bids rather than show a thin or zero stat", () => {
      const view = build({ user: { memberSince: null }, activity: { daysDeployed: 1, bids: 0, leases: leases({ longestRunningDays: 1, computeHours: 0.4 }) } });

      expect(view.stats).toEqual([]);
    });

    it("shows a longest-running deployment of two days and a single compute hour", () => {
      const view = build({ user: { memberSince: null }, activity: { daysDeployed: 1, bids: 0, leases: leases({ longestRunningDays: 2, computeHours: 0.5 }) } });

      expect(view.stats).toEqual([
        { value: "2", unit: "days", label: "Longest-running deployment" },
        { value: "1", unit: "h", label: "Compute hours" }
      ]);
    });
  });

  describe("where it ran", () => {
    it("is absent for a builder who never leased", () => {
      expect(build({ activity: { leases: undefined } })).not.toHaveProperty("whereItRan");
    });

    it("counts providers and countries and lists the countries", () => {
      const view = build({ activity: { leases: leases({ providers: 7, countries: ["United States", "Germany", "Canada", "Singapore"] }) } });

      expect(view.whereItRan).toEqual({ providers: "7 providers", countries: "4 countries", countryNames: "United States · Germany · Canada · Singapore" });
    });

    it("lists four countries and counts the rest", () => {
      const view = build({ activity: { leases: leases({ countries: ["A", "B", "C", "D", "E", "F"] }) } });

      expect(view.whereItRan).toMatchObject({ countries: "6 countries", countryNames: "A · B · C · D · +2 more" });
    });

    it("writes one provider in one country in the singular", () => {
      const view = build({ activity: { leases: leases({ providers: 1, countries: ["Finland"] }) } });

      expect(view.whereItRan).toEqual({ providers: "1 provider", countries: "1 country", countryNames: "Finland" });
    });

    it("shows providers alone when no provider's country is known", () => {
      expect(build({ activity: { leases: leases({ providers: 2, countries: [] }) } }).whereItRan).toEqual({ providers: "2 providers" });
    });
  });

  describe("gpus and biggest deployment", () => {
    it("shows the gpus of a gpu user in place of the biggest deployment", () => {
      const view = build({ activity: { leases: leases({ gpu: { gpuHours: 312.3, models: ["H100", "A100", "RTX 4090"], maxAtOnce: 4 } }) } });

      expect(view.gpus).toEqual({ models: ["H100", "A100", "RTX 4090"], gpuHours: "312", maxAtOnce: "4 GPUs" });
      expect(view).not.toHaveProperty("biggestDeployment");
    });

    it("lists the four most used models", () => {
      const view = build({ activity: { leases: leases({ gpu: { gpuHours: 10, models: ["A", "B", "C", "D", "E"], maxAtOnce: 2 } }) } });

      expect(view.gpus).toMatchObject({ models: ["A", "B", "C", "D"], maxAtOnce: "2 GPUs" });
    });

    it("says nothing about gpus at once for someone who only ever held one", () => {
      const view = build({ activity: { leases: leases({ gpu: { gpuHours: 10, models: ["T4"], maxAtOnce: 1 } }) } });

      expect(view.gpus).toEqual({ models: ["T4"], gpuHours: "10" });
    });

    it("shows the biggest deployment for a builder without gpus", () => {
      const view = build({ activity: { leases: leases({ biggest: { cpuUnits: 16000, memoryBytes: 64 * GB, storageBytes: 500 * GB }, gpu: undefined }) } });

      expect(view.biggestDeployment).toEqual({ cpu: "16 vCPU", memory: "64 GB RAM", storage: "500 GB" });
      expect(view).not.toHaveProperty("gpus");
    });

    it("falls back to the biggest deployment when gpus ran for under half an hour", () => {
      const view = build({ activity: { leases: leases({ gpu: { gpuHours: 0.4, models: ["T4"], maxAtOnce: 1 } }) } });

      expect(view).not.toHaveProperty("gpus");
      expect(view).toHaveProperty("biggestDeployment");
    });

    it("writes fractional CPUs, sub-gigabyte memory and gigabyte boundaries, and leaves out absent storage", () => {
      const small = build({ activity: { leases: leases({ biggest: { cpuUnits: 500, memoryBytes: 512 * MB, storageBytes: 0 }, gpu: undefined }) } });
      const tiny = build({ activity: { leases: leases({ biggest: { cpuUnits: 1250, memoryBytes: 1000, storageBytes: 1.5 * GB }, gpu: undefined }) } });
      const exact = build({ activity: { leases: leases({ biggest: { cpuUnits: 1000, memoryBytes: GB, storageBytes: GB }, gpu: undefined }) } });

      expect(small.biggestDeployment).toEqual({ cpu: "0.5 vCPU", memory: "512 MB RAM" });
      expect(tiny.biggestDeployment).toEqual({ cpu: "1.3 vCPU", memory: "1 MB RAM", storage: "1.5 GB" });
      expect(exact.biggestDeployment).toEqual({ cpu: "1 vCPU", memory: "1 GB RAM", storage: "1 GB" });
    });

    it("keeps two decimals below a tenth of a CPU so the smallest allocation never reads as zero", () => {
      const smallest = build({ activity: { leases: leases({ biggest: { cpuUnits: 10, memoryBytes: GB, storageBytes: 0 }, gpu: undefined }) } });
      const tenth = build({ activity: { leases: leases({ biggest: { cpuUnits: 100, memoryBytes: GB, storageBytes: 0 }, gpu: undefined }) } });
      const justUnder = build({ activity: { leases: leases({ biggest: { cpuUnits: 99, memoryBytes: GB, storageBytes: 0 }, gpu: undefined }) } });

      expect(smallest.biggestDeployment?.cpu).toBe("0.01 vCPU");
      expect(justUnder.biggestDeployment?.cpu).toBe("0.1 vCPU");
      expect(tenth.biggestDeployment?.cpu).toBe("0.1 vCPU");
    });

    it("shows neither card for a builder who never leased", () => {
      const view = build({ activity: { leases: undefined } });

      expect(view).not.toHaveProperty("gpus");
      expect(view).not.toHaveProperty("biggestDeployment");
    });
  });

  describe("community", () => {
    it("carries the builder count", () => {
      expect(build({ community: { builders: 20845 } }).builders).toBe("20,845");
    });

    it("leaves the builder count out when it is unknown", () => {
      expect(build({ community: { builders: 0 } })).not.toHaveProperty("builders");
    });
  });

  describe("next step", () => {
    it("is absent for a builder who leased", () => {
      expect(build({})).not.toHaveProperty("nextStep");
    });

    it("points a builder who drew bids but never leased at accepting one", () => {
      const view = build({ activity: { deployments: 1, bids: 1, leases: undefined } });

      expect(view.nextStep).toBe("Your deployment drew 1 bid from providers. Accept one and it goes live in minutes.");
    });

    it("speaks of several deployments and bids in the plural", () => {
      const view = build({ activity: { deployments: 3, bids: 12, leases: undefined } });

      expect(view.nextStep).toBe("Your deployments drew 12 bids from providers. Accept one and it goes live in minutes.");
    });

    it("leaves bids out for a builder nobody bid for", () => {
      const view = build({ activity: { deployments: 2, bids: 0, leases: undefined } });

      expect(view.nextStep).toBe("Your next deployment is one accepted bid away from going live.");
    });
  });

  function build(input: {
    user?: Partial<YearRecapViewInput["user"]>;
    activity?: Partial<YearRecapActivity>;
    community?: Partial<YearRecapViewInput["community"]>;
  }) {
    return buildYearRecapView({
      window: yearRecapWindow(2026),
      user: { name: "alex", memberSince: new Date("2025-03-02T00:00:00Z"), ...input.user },
      activity: {
        deployments: 121,
        monthlyDeployments: [4, 6, 3, 8, 5, 2, 7, 9, 14, 41, 22],
        daysDeployed: 38,
        bids: 214,
        leases: leases(),
        ...input.activity
      },
      community: { builders: 20845, topPercent: 12, ...input.community }
    });
  }

  function leases(overrides: Partial<YearRecapLeaseSummary> = {}): YearRecapLeaseSummary {
    return {
      computeHours: 1840,
      longestRunningDays: 94,
      providers: 7,
      countries: ["United States", "Germany"],
      biggest: { cpuUnits: 16000, memoryBytes: 64 * GB, storageBytes: 500 * GB },
      gpu: { gpuHours: 312, models: ["H100"], maxAtOnce: 4 },
      ...overrides
    };
  }
});
