import { describe, expect, it } from "vitest";

import {
  emptyProviderGraphData,
  fromLegacyProviderStats,
  fromProviderDailyStats,
  type ProviderDayTotals,
  toProviderGraphData
} from "./provider-graph-data.mapper";

import { createProviderDailyStats } from "@test/seeders/provider-daily-stats.seeder";

describe("provider graph data mapper", () => {
  describe(toProviderGraphData.name, () => {
    const midday = new Date("2026-03-03T12:00:00.000Z");

    it("compares the last day with the one before and lists every day for the requested metric", () => {
      const days = [aDay({ date: "2026-03-01", cpu: 100 }), aDay({ date: "2026-03-02", cpu: 200 }), aDay({ date: "2026-03-03", cpu: 300 })];

      expect(toProviderGraphData(days, "cpu", midday)).toEqual({
        currentValue: 300,
        compareValue: 200,
        snapshots: [
          { date: "2026-03-01T00:00:00.000Z", value: 100 },
          { date: "2026-03-02T00:00:00.000Z", value: 200 },
          { date: "2026-03-03T00:00:00.000Z", value: 300 }
        ],
        now: { count: 3, cpu: 300, gpu: 4, memory: 5, storage: 6 },
        compare: { count: 3, cpu: 200, gpu: 4, memory: 5, storage: 6 }
      });
    });

    it("lists the metrics in the legacy key order", () => {
      const days = [aDay({ date: "2026-03-02" }), aDay({ date: "2026-03-03" })];

      const graph = toProviderGraphData(days, "count", midday);

      expect(Object.keys(graph)).toEqual(["currentValue", "compareValue", "snapshots", "now", "compare"]);
      expect(Object.keys(graph.now)).toEqual(["count", "cpu", "gpu", "memory", "storage"]);
    });

    it("returns the empty graph when fewer than two days are known", () => {
      const graph = toProviderGraphData([aDay({ date: "2026-03-03" })], "cpu", midday);

      expect(graph).toEqual(emptyProviderGraphData);
      expect(graph).not.toBe(emptyProviderGraphData);
    });

    it("drops today during the first fifteen minutes after midnight UTC", () => {
      const days = [aDay({ date: "2026-03-01", gpu: 1 }), aDay({ date: "2026-03-02", gpu: 2 }), aDay({ date: "2026-03-03", gpu: 3 })];

      const graph = toProviderGraphData(days, "gpu", new Date("2026-03-03T00:15:59.999Z"));

      expect(graph.currentValue).toBe(2);
      expect(graph.snapshots.map(snapshot => snapshot.date)).toEqual(["2026-03-01T00:00:00.000Z", "2026-03-02T00:00:00.000Z"]);
    });

    it("keeps today once the first fifteen minutes after midnight UTC have passed", () => {
      const days = [aDay({ date: "2026-03-02", gpu: 2 }), aDay({ date: "2026-03-03", gpu: 3 })];

      expect(toProviderGraphData(days, "gpu", new Date("2026-03-03T00:16:00.000Z")).currentValue).toBe(3);
    });

    it("keeps today past the first hour of the day", () => {
      const days = [aDay({ date: "2026-03-02", gpu: 2 }), aDay({ date: "2026-03-03", gpu: 3 })];

      expect(toProviderGraphData(days, "gpu", new Date("2026-03-03T01:05:00.000Z")).currentValue).toBe(3);
    });

    it("keeps the last day around midnight when it is not today", () => {
      const days = [aDay({ date: "2026-03-01", gpu: 1 }), aDay({ date: "2026-03-02", gpu: 2 })];

      expect(toProviderGraphData(days, "gpu", new Date("2026-03-03T00:05:00.000Z")).currentValue).toBe(2);
    });

    it("returns the empty graph around midnight when no day is known", () => {
      expect(toProviderGraphData([], "gpu", new Date("2026-03-03T00:05:00.000Z"))).toEqual(emptyProviderGraphData);
    });

    function aDay(overrides: Partial<ProviderDayTotals> & { date: string }): ProviderDayTotals {
      return { count: 3, cpu: 3, gpu: 4, memory: 5, storage: 6, ...overrides, date: `${overrides.date}T00:00:00.000Z` };
    }
  });

  describe(fromLegacyProviderStats.name, () => {
    it("reads the summed columns the chain database returns as strings", () => {
      expect(
        fromLegacyProviderStats({ date: new Date("2026-03-03T00:00:00.000Z"), count: 2, cpu: "2736", gpu: "2742", memory: "2748", storage: "5514" })
      ).toEqual({ date: "2026-03-03T00:00:00.000Z", count: 2, cpu: 2736, gpu: 2742, memory: 2748, storage: 5514 });
    });

    it("reads a count returned as a string and a missing sum as zero", () => {
      expect(
        fromLegacyProviderStats({
          date: new Date("2026-03-03T00:00:00.000Z"),
          count: "7",
          cpu: null,
          gpu: "1",
          memory: "1",
          storage: "1"
        })
      ).toEqual({ date: "2026-03-03T00:00:00.000Z", count: 7, cpu: 0, gpu: 1, memory: 1, storage: 1 });
    });
  });

  describe(fromProviderDailyStats.name, () => {
    it("sums active, pending and available capacity and adds persistent to ephemeral storage", () => {
      const stats = createProviderDailyStats({
        date: "2026-03-03",
        providerCount: 83,
        cpu: { active: 1, pending: 2, available: 3 },
        gpu: { active: 4, pending: 5, available: 6 },
        memory: { active: 7, pending: 8, available: 9 },
        ephemeralStorage: { active: 10, pending: 11, available: 12 },
        persistentStorage: { active: 13, pending: 14, available: 15 }
      });

      expect(fromProviderDailyStats(stats)).toEqual({ date: "2026-03-03T00:00:00.000Z", count: 83, cpu: 6, gpu: 15, memory: 24, storage: 75 });
    });
  });
});
