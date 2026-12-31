import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ProviderIncidentHistory, ProviderIncidentRepository } from "@src/repositories/provider-incident/provider-incident.repository";
import { ProviderUptimeService } from "./provider-uptime.service";

const NOW = new Date("2026-01-31T00:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const THIRTY_DAYS_AGO = new Date("2026-01-01T00:00:00.000Z");

describe(ProviderUptimeService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("findAll", () => {
    it("reads incidents back to the start of the 30-day window, up to now", async () => {
      const { service, incidentRepository } = setup({ histories: [] });

      await service.findAll();

      expect(incidentRepository.findIncidentHistories).toHaveBeenCalledWith({ since: THIRTY_DAYS_AGO, until: NOW });
    });

    it("computes the uptime of every tracked provider", async () => {
      const { service } = setup({
        histories: [
          { owner: "akash1steady", trackedSince: THIRTY_DAYS_AGO, incidents: [] },
          { owner: "akash1flaky", trackedSince: THIRTY_DAYS_AGO, incidents: [{ startedAt: hoursAgo(6), endedAt: null }] }
        ]
      });

      const uptimes = await service.findAll();

      expect(uptimes).toEqual([
        { owner: "akash1steady", uptime1d: 1, uptime7d: 1, uptime30d: 1 },
        { owner: "akash1flaky", uptime1d: 0.75, uptime7d: 1 - 6 / (7 * 24), uptime30d: 1 - 6 / (30 * 24) }
      ]);
    });
  });

  describe("findOne", () => {
    it("reads only the requested provider's incidents", async () => {
      const { service, incidentRepository } = setup({ histories: [] });

      await service.findOne("akash1steady");

      expect(incidentRepository.findIncidentHistories).toHaveBeenCalledWith({ since: THIRTY_DAYS_AGO, until: NOW, owner: "akash1steady" });
    });

    it("returns the provider's uptime with its 24-hour timeline", async () => {
      const { service } = setup({
        histories: [
          { owner: "akash1flaky", trackedSince: THIRTY_DAYS_AGO, incidents: [{ startedAt: new Date(NOW.getTime() - 10 * 60 * 1000), endedAt: null }] }
        ]
      });

      const uptime = await service.findOne("akash1flaky");

      expect(uptime).toMatchObject({ owner: "akash1flaky", uptime1d: 1 - 10 / (24 * 60) });
      expect(uptime?.timeline).toHaveLength(96);
      expect(uptime?.timeline.at(-1)).toEqual({ checkDate: NOW, isOnline: false });
      expect(uptime?.timeline.at(-2)?.isOnline).toBe(true);
    });

    it("returns null for a provider the inventory does not track", async () => {
      const { service } = setup({ histories: [] });

      expect(await service.findOne("akash1unknown")).toBeNull();
    });
  });

  function hoursAgo(hours: number): Date {
    return new Date(NOW.getTime() - hours * HOUR_MS);
  }

  function setup(input: { histories: ProviderIncidentHistory[] }) {
    vi.useFakeTimers({ now: NOW });
    const incidentRepository = mock<ProviderIncidentRepository>();
    incidentRepository.findIncidentHistories.mockResolvedValue(input.histories);
    const service = new ProviderUptimeService(incidentRepository);
    return { service, incidentRepository };
  }
});
