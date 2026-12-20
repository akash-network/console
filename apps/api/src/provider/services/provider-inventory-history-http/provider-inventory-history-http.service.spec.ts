import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderConfig } from "@src/provider/providers/config.provider";
import { MAX_DAILY_STATS_WINDOW_DAYS, ProviderInventoryHistoryHttpService, splitIntoWindows } from "./provider-inventory-history-http.service";

import { createGpuDailyStats, createProviderDailyStats } from "@test/seeders/provider-daily-stats.seeder";

const INVENTORY_URL = "http://provider-inventory:3092";

describe(ProviderInventoryHistoryHttpService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("findProviderDailyStats", () => {
    it("asks provider inventory for the window with the grace and gpu filter it was given", async () => {
      const { service, fetchMock } = setup({ bodies: [{ data: [] }] });

      await service.findProviderDailyStats({ from: "2026-01-01", to: "2026-01-31", dayEndGraceMinutes: 180, gpuProvidersOnly: true });

      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        new URL(`${INVENTORY_URL}/v1/provider-daily-stats?from=2026-01-01&to=2026-01-31&dayEndGraceMinutes=180&gpuProvidersOnly=true`),
        { signal: expect.any(AbortSignal) }
      );
    });

    it("leaves out the filters it was not given", async () => {
      const { service, fetchMock } = setup({ bodies: [{ data: [] }] });

      await service.findProviderDailyStats({ from: "2026-01-01", to: "2026-01-31" });

      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${INVENTORY_URL}/v1/provider-daily-stats?from=2026-01-01&to=2026-01-31`), expect.anything());
    });

    it("joins the days of every window in order when the range spans several windows", async () => {
      const firstWindowDay = createProviderDailyStats({ date: "2024-01-01" });
      const secondWindowDay = createProviderDailyStats({ date: "2025-02-04" });
      const { service, fetchMock } = setup({ bodies: [{ data: [firstWindowDay] }, { data: [secondWindowDay] }] });

      const days = await service.findProviderDailyStats({ from: "2024-01-01", to: "2025-02-04" });

      expect(days).toEqual([firstWindowDay, secondWindowDay]);
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
        `${INVENTORY_URL}/v1/provider-daily-stats?from=2024-01-01&to=2025-02-03`,
        `${INVENTORY_URL}/v1/provider-daily-stats?from=2025-02-04&to=2025-02-04`
      ]);
    });

    it("rejects when provider inventory answers with an error status", async () => {
      const { service } = setup({ bodies: [{ message: "boom" }], status: 500 });

      await expect(service.findProviderDailyStats({ from: "2026-01-01", to: "2026-01-31" })).rejects.toThrow(
        "Provider inventory returned 500 for /v1/provider-daily-stats?from=2026-01-01&to=2026-01-31"
      );
    });

    it("rejects a body that does not match the daily stats contract", async () => {
      const { service } = setup({ bodies: [{ data: [{ date: "2026-01-01", providerCount: "many" }] }] });

      await expect(service.findProviderDailyStats({ from: "2026-01-01", to: "2026-01-31" })).rejects.toThrow();
    });

    it("gives up after the configured timeout", async () => {
      const { service, fetchMock } = setup({ bodies: [{ data: [] }], timeoutMs: 1234 });
      const timeoutSpy = vi.spyOn(AbortSignal, "timeout");

      await service.findProviderDailyStats({ from: "2026-01-01", to: "2026-01-01" });

      expect(timeoutSpy).toHaveBeenCalledWith(1234);
      expect(fetchMock).toHaveBeenCalledWith(expect.any(URL), { signal: timeoutSpy.mock.results[0].value });
    });
  });

  describe("findGpuDailyStats", () => {
    it("asks provider inventory for the window and model it was given and returns its rows", async () => {
      const row = createGpuDailyStats({ date: "2026-01-02" });
      const { service, fetchMock } = setup({ bodies: [{ data: [row] }] });

      const rows = await service.findGpuDailyStats({ from: "2026-01-01", to: "2026-01-31", vendor: "nvidia", model: "h100" });

      expect(rows).toEqual([row]);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        new URL(`${INVENTORY_URL}/v1/gpu-daily-stats?from=2026-01-01&to=2026-01-31&vendor=nvidia&model=h100`),
        expect.anything()
      );
    });

    it("leaves out the vendor and model it was not given", async () => {
      const { service, fetchMock } = setup({ bodies: [{ data: [] }] });

      await service.findGpuDailyStats({ from: "2026-01-01", to: "2026-01-31" });

      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${INVENTORY_URL}/v1/gpu-daily-stats?from=2026-01-01&to=2026-01-31`), expect.anything());
    });

    it("rejects a body that does not match the gpu daily stats contract", async () => {
      const { service } = setup({ bodies: [{ data: [{ ...createGpuDailyStats(), leasedGpus: 1.5 }] }] });

      await expect(service.findGpuDailyStats({ from: "2026-01-01", to: "2026-01-31" })).rejects.toThrow();
    });
  });

  describe("splitIntoWindows", () => {
    it("keeps a range that fits one window whole", () => {
      expect(splitIntoWindows({ from: "2026-01-01", to: "2026-01-01" })).toEqual([{ from: "2026-01-01", to: "2026-01-01" }]);
    });

    it("cuts a range into consecutive windows of the largest size provider inventory accepts", () => {
      const windows = splitIntoWindows({ from: "2021-03-08", to: "2023-06-01" });

      expect(windows).toEqual([
        { from: "2021-03-08", to: "2022-04-11" },
        { from: "2022-04-12", to: "2023-05-16" },
        { from: "2023-05-17", to: "2023-06-01" }
      ]);
      expect(MAX_DAILY_STATS_WINDOW_DAYS).toBe(400);
    });

    it("keeps a range of exactly one window whole", () => {
      expect(splitIntoWindows({ from: "2024-01-01", to: "2025-02-03" })).toEqual([{ from: "2024-01-01", to: "2025-02-03" }]);
    });

    it("returns no window when the range ends before it starts", () => {
      expect(splitIntoWindows({ from: "2026-01-02", to: "2026-01-01" })).toEqual([]);
    });
  });

  function setup(input: { bodies: unknown[]; status?: number; timeoutMs?: number }) {
    const config: ProviderConfig = {
      PROVIDER_UPTIME_GRACE_PERIOD_MINUTES: 180,
      PROVIDER_INVENTORY_API_URL: INVENTORY_URL,
      PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000
    };
    const fetchMock = vi.spyOn(globalThis, "fetch");
    input.bodies.forEach(body => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status: input.status ?? 200 })));

    return { service: new ProviderInventoryHistoryHttpService(config), fetchMock };
  }
});
