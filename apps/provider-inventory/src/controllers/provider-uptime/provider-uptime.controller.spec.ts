import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ProviderUptimeService } from "@src/services/provider-uptime/provider-uptime.service";
import { ProviderUptimeController } from "./provider-uptime.controller";

describe(ProviderUptimeController.name, () => {
  describe("listUptimes", () => {
    it("answers with the uptime of every tracked provider", async () => {
      const { controller, uptimeService } = setup();
      uptimeService.findAll.mockResolvedValue([{ owner: "akash1steady", uptime1d: 1, uptime7d: 0.99, uptime30d: null }]);

      expect(await controller.listUptimes()).toEqual({ providers: [{ owner: "akash1steady", uptime1d: 1, uptime7d: 0.99, uptime30d: null }] });
    });
  });

  describe("getUptime", () => {
    it("answers with the provider's uptime and its timeline dated in ISO 8601", async () => {
      const { controller, uptimeService } = setup();
      uptimeService.findOne.mockResolvedValue({
        owner: "akash1flaky",
        uptime1d: 0.5,
        uptime7d: 0.9,
        uptime30d: 0.95,
        timeline: [
          { checkDate: new Date("2026-01-30T23:45:00.000Z"), isOnline: true },
          { checkDate: new Date("2026-01-31T00:00:00.000Z"), isOnline: false }
        ]
      });

      const uptime = await controller.getUptime("akash1flaky");

      expect(uptimeService.findOne).toHaveBeenCalledWith("akash1flaky");
      expect(uptime).toEqual({
        owner: "akash1flaky",
        uptime1d: 0.5,
        uptime7d: 0.9,
        uptime30d: 0.95,
        timeline: [
          { checkDate: "2026-01-30T23:45:00.000Z", isOnline: true },
          { checkDate: "2026-01-31T00:00:00.000Z", isOnline: false }
        ]
      });
    });

    it("answers 404 for a provider the inventory does not track", async () => {
      const { controller, uptimeService } = setup();
      uptimeService.findOne.mockResolvedValue(null);

      await expect(controller.getUptime("akash1unknown")).rejects.toMatchObject({ status: 404, message: "Provider akash1unknown is not in the inventory" });
    });
  });

  function setup() {
    const uptimeService = mock<ProviderUptimeService>();
    const controller = new ProviderUptimeController(uptimeService);
    return { controller, uptimeService };
  }
});
