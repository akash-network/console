import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { cacheEngine } from "@src/caching/helpers";
import type { ProviderInventoryStateHttpService } from "@src/provider/services/provider-inventory-state-http/provider-inventory-state-http.service";
import { fromProviderInventory } from "@src/utils/map/provider-status";
import { ProviderInventoryStatusService } from "./provider-inventory-status.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createProviderState, createProviderUptime, createProviderUptimeDetail } from "@test/seeders/provider-state.seeder";

describe(ProviderInventoryStatusService.name, () => {
  describe("findStatuses", () => {
    it("merges each provider's inventory state with its uptime", async () => {
      const state = createProviderState();
      const uptime = createProviderUptime({ owner: state.owner });
      const { service, httpService } = setup({ states: [state], uptimes: [createProviderUptime(), uptime] });

      const statusOf = await service.findStatuses([state.owner]);

      expect(statusOf(state.owner)).toEqual(fromProviderInventory(state, uptime));
      expect(httpService.findProviderStates).toHaveBeenCalledWith([state.owner]);
    });

    it("reads every tracked provider when no owners are given", async () => {
      const { service, httpService } = setup({ states: [], uptimes: [] });

      await service.findStatuses();

      expect(httpService.findProviderStates).toHaveBeenCalledWith(undefined);
    });

    it("reads a provider the inventory does not track as offline", async () => {
      const { service } = setup({ states: [createProviderState()], uptimes: [] });

      const statusOf = await service.findStatuses();

      expect(statusOf(createAkashAddress())).toEqual(fromProviderInventory(undefined, undefined));
    });

    it("reuses the uptime of every provider across lookups", async () => {
      const { service, httpService } = setup({ states: [], uptimes: [] });

      await service.findStatuses([createAkashAddress()]);
      await service.findStatuses([createAkashAddress()]);

      expect(httpService.findProviderUptimes).toHaveBeenCalledTimes(1);
      expect(httpService.findProviderStates).toHaveBeenCalledTimes(2);
    });
  });

  describe("findStatusDetail", () => {
    it("merges the provider's inventory state with its uptime and lists its timeline with the check date as id", async () => {
      const state = createProviderState();
      const uptime = createProviderUptimeDetail({
        owner: state.owner,
        timeline: [
          { checkDate: "2026-12-20T09:45:00.000Z", isOnline: true },
          { checkDate: "2026-12-20T10:00:00.000Z", isOnline: false }
        ]
      });
      const { service, httpService } = setup({ state, uptime });

      const detail = await service.findStatusDetail(state.owner);

      expect(detail).toEqual({
        status: fromProviderInventory(state, uptime),
        uptime: [
          { id: "2026-12-20T09:45:00.000Z", isOnline: true, checkDate: new Date("2026-12-20T09:45:00.000Z") },
          { id: "2026-12-20T10:00:00.000Z", isOnline: false, checkDate: new Date("2026-12-20T10:00:00.000Z") }
        ]
      });
      expect(httpService.findProviderState).toHaveBeenCalledWith(state.owner);
      expect(httpService.findProviderUptime).toHaveBeenCalledWith(state.owner);
    });

    it("reads a provider the inventory does not track as offline with no timeline", async () => {
      const { service } = setup({ state: null, uptime: null });

      expect(await service.findStatusDetail(createAkashAddress())).toEqual({ status: fromProviderInventory(undefined, undefined), uptime: [] });
    });
  });

  function setup(input: {
    states?: ReturnType<typeof createProviderState>[];
    uptimes?: ReturnType<typeof createProviderUptime>[];
    state?: ReturnType<typeof createProviderState> | null;
    uptime?: ReturnType<typeof createProviderUptimeDetail> | null;
  }) {
    cacheEngine.clearAllKeyInCache();
    const httpService = mock<ProviderInventoryStateHttpService>();
    httpService.findProviderStates.mockResolvedValue(input.states ?? []);
    httpService.findProviderUptimes.mockResolvedValue(input.uptimes ?? []);
    httpService.findProviderState.mockResolvedValue(input.state ?? null);
    httpService.findProviderUptime.mockResolvedValue(input.uptime ?? null);

    return { service: new ProviderInventoryStatusService(httpService), httpService };
  }
});
