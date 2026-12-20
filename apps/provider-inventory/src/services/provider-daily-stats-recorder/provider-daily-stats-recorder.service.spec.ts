import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { summarizeProviderDay } from "@src/domain/provider-day-summary/provider-day-summary";
import { providerDailyStatsRecords } from "@src/metrics/metrics";
import type { EnvConfig } from "@src/providers/app-config.provider";
import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import type { ProviderDailyStatsRepository, ProviderToRecord } from "@src/repositories/provider-daily-stats/provider-daily-stats.repository";
import type { TimerService } from "@src/services/timer/timer.service";
import type { ClusterState } from "@src/types/inventory";
import { ProviderDailyStatsRecorderService } from "./provider-daily-stats-recorder.service";

const INTERVAL_MS = 15 * 60 * 1000;

describe(ProviderDailyStatsRecorderService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("logs under its own context", () => {
    const { loggerFactory } = setup();

    expect(loggerFactory).toHaveBeenCalledWith({ context: "ProviderDailyStatsRecorder" });
  });

  describe("recordToday", () => {
    it("records the summary of every live provider under today's utc date", async () => {
      vi.useFakeTimers({ now: new Date("2026-03-01T23:59:30.000Z") });
      const inventory: ClusterState = {
        leaseCount: 2,
        nodes: [
          {
            name: "node-1",
            cpu: { allocatable: 4000, allocated: 1000 },
            memory: { allocatable: 100, allocated: 50 },
            ephemeralStorage: { allocatable: 10, allocated: 0 },
            gpu: { quantity: { allocatable: 1, allocated: 1 }, info: [{ vendor: "nvidia", name: "t4", modelId: "", interface: "pcie", memorySize: "16Gi" }] },
            storageClasses: [],
            cpus: []
          }
        ]
      };
      const { recorder, repository } = setup({ providers: [{ owner: "akash1a", hostUri: "https://a:8443", inventory }] });

      await recorder.recordToday();

      expect(repository.recordDay).toHaveBeenCalledWith({
        date: "2026-03-01",
        recordedAt: new Date("2026-03-01T23:59:30.000Z"),
        providers: [{ owner: "akash1a", hostUri: "https://a:8443", ...summarizeProviderDay(inventory) }]
      });
    });

    it("logs how many providers it recorded", async () => {
      vi.useFakeTimers({ now: new Date("2026-03-01T10:00:00.000Z") });
      const { recorder, logger } = setup({ providers: [createProvider("akash1a"), createProvider("akash1b")] });

      await recorder.recordToday();

      expect(logger.info).toHaveBeenCalledWith({
        event: "PROVIDER_DAILY_STATS_RECORDED",
        date: "2026-03-01",
        providerCount: 2,
        skippedCount: 0,
        completedInMs: 0
      });
    });

    it("counts the providers it recorded", async () => {
      const { recorder, records } = setup({ providers: [createProvider("akash1a"), createProvider("akash1b")] });

      await recorder.recordToday();

      expect(records).toHaveBeenCalledWith(2, { outcome: "recorded" });
      expect(records).not.toHaveBeenCalledWith(expect.anything(), { outcome: "out_of_range" });
    });

    it("skips a provider reporting values its columns cannot hold and records the others", async () => {
      vi.useFakeTimers({ now: new Date("2026-03-01T10:00:00.000Z") });
      const oversized: ProviderToRecord = { owner: "akash1huge", hostUri: "https://huge:8443", inventory: { leaseCount: 2 ** 32 - 1 } };
      const { recorder, repository, logger, records } = setup({ providers: [createProvider("akash1a"), oversized, createProvider("akash1b")] });

      await recorder.recordToday();

      expect(repository.recordDay).toHaveBeenCalledWith(
        expect.objectContaining({ providers: [expect.objectContaining({ owner: "akash1a" }), expect.objectContaining({ owner: "akash1b" })] })
      );
      expect(logger.warn).toHaveBeenCalledWith({
        event: "PROVIDER_DAILY_STATS_OUT_OF_RANGE",
        date: "2026-03-01",
        owner: "akash1huge",
        hostUri: "https://huge:8443"
      });
      expect(records).toHaveBeenCalledWith(1, { outcome: "out_of_range" });
      expect(records).toHaveBeenCalledWith(2, { outcome: "recorded" });
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ providerCount: 2, skippedCount: 1 }));
    });

    it("logs an error instead of throwing when the stats cannot be recorded", async () => {
      vi.useFakeTimers({ now: new Date("2026-03-01T10:00:00.000Z") });
      const { recorder, repository, logger } = setup();
      const error = new Error("connection terminated");
      repository.recordDay.mockRejectedValue(error);

      await expect(recorder.recordToday()).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith({ event: "PROVIDER_DAILY_STATS_ERROR", date: "2026-03-01", error });
      expect(logger.info).not.toHaveBeenCalled();
    });
  });

  describe("start", () => {
    it("records immediately and again after every interval", async () => {
      vi.useFakeTimers();
      const { recorder, repository } = setup();

      recorder.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(INTERVAL_MS - 1);
      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(2);
      recorder.stop();
    });

    it("waits for the interval without holding the process open and wakes up on stop", async () => {
      vi.useFakeTimers();
      const { recorder, timer } = setup();

      recorder.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(timer.delay).toHaveBeenCalledWith(INTERVAL_MS, undefined, { signal: expect.any(AbortSignal), ref: false });
      const [, , options] = timer.delay.mock.calls[0] as [number, undefined, { signal: AbortSignal }];
      recorder.stop();
      expect(options.signal.aborted).toBe(true);
    });

    it("keeps a single loop when started twice", async () => {
      vi.useFakeTimers();
      const { recorder, repository } = setup();

      recorder.start();
      recorder.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);

      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(2);
      recorder.stop();
    });

    it("keeps the loop going after a failed run", async () => {
      vi.useFakeTimers();
      const { recorder, repository } = setup();
      repository.findProvidersToRecord.mockRejectedValueOnce(new Error("connection terminated"));

      recorder.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);

      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(2);
      recorder.stop();
    });

    it("waits for a run to finish before scheduling the next one", async () => {
      vi.useFakeTimers();
      const { recorder, repository } = setup();
      repository.recordDay.mockImplementation(() => new Promise(resolve => setTimeout(resolve, INTERVAL_MS)));

      recorder.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(2);
      recorder.stop();
    });
  });

  describe("stop", () => {
    it("does nothing when the loop was never started", () => {
      const { recorder, repository } = setup();

      expect(() => recorder.stop()).not.toThrow();
      expect(repository.findProvidersToRecord).not.toHaveBeenCalled();
    });

    it("stops scheduling runs", async () => {
      vi.useFakeTimers();
      const { recorder, repository } = setup();

      recorder.start();
      await vi.advanceTimersByTimeAsync(0);
      recorder.stop();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS * 3);

      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(1);
    });

    it("does not schedule another run when stopped while a run is in progress", async () => {
      vi.useFakeTimers();
      const { recorder, repository, timer } = setup();
      repository.recordDay.mockImplementation(async () => {
        recorder.stop();
      });

      recorder.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(1);
      expect(timer.delay).not.toHaveBeenCalled();
    });

    it("can be restarted after being stopped", async () => {
      vi.useFakeTimers();
      const { recorder, repository } = setup();

      recorder.start();
      await vi.advanceTimersByTimeAsync(0);
      recorder.stop();
      recorder.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(2);
      recorder.stop();
    });
  });

  describe("dispose", () => {
    it("stops the loop", async () => {
      vi.useFakeTimers();
      const { recorder, repository } = setup();

      recorder.start();
      await vi.advanceTimersByTimeAsync(0);
      recorder.dispose();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS * 2);

      expect(repository.findProvidersToRecord).toHaveBeenCalledTimes(1);
    });
  });

  function setup(input: { providers?: ProviderToRecord[] } = {}) {
    const repository = mock<ProviderDailyStatsRepository>();
    repository.findProvidersToRecord.mockResolvedValue(input.providers ?? []);
    repository.recordDay.mockResolvedValue();

    const timer = mock<TimerService>();
    timer.delay.mockImplementation(delayHonoringSignal);
    const config = mock<EnvConfig>({ PROVIDER_DAILY_STATS_INTERVAL_MS: INTERVAL_MS });
    const logger = mock<ReturnType<LoggerFactory>>();
    const loggerFactory = vi.fn<LoggerFactory>(() => logger);

    const records = vi.spyOn(providerDailyStatsRecords, "add");

    const recorder = new ProviderDailyStatsRecorderService(repository, timer, config, loggerFactory);

    return { recorder, repository, timer, config, logger, loggerFactory, records };
  }
});

function delayHonoringSignal<T>(ms?: number, value?: T, options?: { signal?: AbortSignal }): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const handle = setTimeout(() => resolve(value as T), ms);
    options?.signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(handle);
        reject(options.signal?.reason);
      },
      { once: true }
    );
  });
}

function createProvider(owner: string): ProviderToRecord {
  return { owner, hostUri: `https://${owner}:8443`, inventory: {} };
}
