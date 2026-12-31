import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { providerEnrichmentChecks } from "@src/metrics/metrics";
import type { EnvConfig } from "@src/providers/app-config.provider";
import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import type { ProviderInventoryRepository } from "@src/repositories/provider-inventory/provider-inventory.repository";
import type { IpGeolocationClient } from "@src/services/ip-geolocation-client/ip-geolocation-client.service";
import type { ProviderVersionClient } from "@src/services/provider-version-client/provider-version-client.service";
import type { TimerService } from "@src/services/timer/timer.service";
import type { IpLocation, ProviderToEnrich } from "@src/types/provider-enrichment";
import { ProviderEnrichmentSchedulerService } from "./provider-enrichment-scheduler.service";

const LOCATION: IpLocation = { region: "Ontario", regionCode: "ON", country: "Canada", countryCode: "CA", lat: 43.65, lon: -79.38 };

describe(ProviderEnrichmentSchedulerService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("logs under its own context", () => {
    const { loggerFactory } = setup();

    expect(loggerFactory).toHaveBeenCalledWith({ context: "ProviderEnrichmentScheduler" });
  });

  describe("enrichOnlineProviders", () => {
    it("stores the versions each online provider reports", async () => {
      const { scheduler, repository, versionClient, checks } = setup({
        providers: [createProvider({ owner: "akash1a", hostUri: "https://a.test:8443" }), createProvider({ owner: "akash1b", hostUri: "https://b.test:8443" })]
      });
      versionClient.getVersions.mockImplementation(async hostUri =>
        hostUri === "https://a.test:8443" ? { akashVersion: "0.6.4", cosmosSdkVersion: "0.45.16" } : { akashVersion: "0.8.0", cosmosSdkVersion: null }
      );

      await scheduler.enrichOnlineProviders();

      expect(repository.updateVersions).toHaveBeenCalledWith("akash1a", { akashVersion: "0.6.4", cosmosSdkVersion: "0.45.16" });
      expect(repository.updateVersions).toHaveBeenCalledWith("akash1b", { akashVersion: "0.8.0", cosmosSdkVersion: null });
      expect(checks).toHaveBeenCalledWith(1, { kind: "version", outcome: "updated" });
    });

    it("counts a version check refused for a private host as refused", async () => {
      const { scheduler, repository, versionClient, logger, checks } = setup({
        providers: [createProvider({ owner: "akash1a", hostUri: "https://a.test:8443" })]
      });
      const error = Object.assign(new Error("Hostname a.test resolved to forbidden address 10.0.0.1"), { code: "EFORBIDDEN" });
      versionClient.getVersions.mockRejectedValue(error);

      await scheduler.enrichOnlineProviders();

      expect(repository.updateVersions).not.toHaveBeenCalled();
      expect(checks).toHaveBeenCalledWith(1, { kind: "version", outcome: "refused" });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "PROVIDER_VERSION_CHECK_FAILED",
        owner: "akash1a",
        hostUri: "https://a.test:8443",
        outcome: "refused",
        error
      });
    });

    it("counts any other version check failure as an error and keeps the stored versions", async () => {
      const { scheduler, repository, versionClient, logger, checks } = setup({
        providers: [createProvider({ owner: "akash1a", hostUri: "https://a.test:8443" })]
      });
      const error = new Error("Provider version request failed with status code 502");
      versionClient.getVersions.mockRejectedValue(error);

      await scheduler.enrichOnlineProviders();

      expect(repository.updateVersions).not.toHaveBeenCalled();
      expect(checks).toHaveBeenCalledWith(1, { kind: "version", outcome: "error" });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "PROVIDER_VERSION_CHECK_FAILED",
        owner: "akash1a",
        hostUri: "https://a.test:8443",
        outcome: "error",
        error
      });
    });

    it("looks up and stores the location of a provider whose ip changed", async () => {
      const { scheduler, repository, geolocationClient, checks } = setup({ providers: [createProvider({ owner: "akash1a", ip: "198.51.100.1" })] });
      geolocationClient.resolveIp.mockResolvedValue("203.0.113.10");
      geolocationClient.getLocation.mockResolvedValue(LOCATION);

      await scheduler.enrichOnlineProviders();

      expect(geolocationClient.getLocation).toHaveBeenCalledWith("203.0.113.10");
      expect(repository.updateLocation).toHaveBeenCalledWith("akash1a", { ip: "203.0.113.10", ...LOCATION });
      expect(repository.markLocationChecked).not.toHaveBeenCalled();
      expect(checks).toHaveBeenCalledWith(1, { kind: "location", outcome: "updated" });
    });

    it("looks up the location of a provider that has none yet", async () => {
      const { scheduler, repository, geolocationClient } = setup({ providers: [createProvider({ owner: "akash1a", ip: null })] });
      geolocationClient.resolveIp.mockResolvedValue("203.0.113.10");
      geolocationClient.getLocation.mockResolvedValue(LOCATION);

      await scheduler.enrichOnlineProviders();

      expect(repository.updateLocation).toHaveBeenCalledWith("akash1a", { ip: "203.0.113.10", ...LOCATION });
    });

    it("only marks the location as checked when the provider's ip has not changed", async () => {
      const { scheduler, repository, geolocationClient, checks } = setup({ providers: [createProvider({ owner: "akash1a", ip: "203.0.113.10" })] });
      geolocationClient.resolveIp.mockResolvedValue("203.0.113.10");

      await scheduler.enrichOnlineProviders();

      expect(geolocationClient.getLocation).not.toHaveBeenCalled();
      expect(repository.updateLocation).not.toHaveBeenCalled();
      expect(repository.markLocationChecked).toHaveBeenCalledWith("akash1a");
      expect(checks).toHaveBeenCalledWith(1, { kind: "location", outcome: "unchanged" });
    });

    it("refuses to locate a provider whose host resolves to a private address", async () => {
      const { scheduler, repository, geolocationClient, logger, checks } = setup({
        providers: [createProvider({ owner: "akash1a", hostUri: "https://a.test:8443", ip: null })]
      });
      geolocationClient.resolveIp.mockResolvedValue("10.0.0.7");

      await scheduler.enrichOnlineProviders();

      expect(geolocationClient.getLocation).not.toHaveBeenCalled();
      expect(repository.updateLocation).not.toHaveBeenCalled();
      expect(repository.markLocationChecked).not.toHaveBeenCalled();
      expect(checks).toHaveBeenCalledWith(1, { kind: "location", outcome: "refused" });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "PROVIDER_LOCATION_CHECK_FAILED",
        owner: "akash1a",
        hostUri: "https://a.test:8443",
        outcome: "refused",
        ip: "10.0.0.7"
      });
    });

    it("counts a host without any ipv4 address as unresolved", async () => {
      const { scheduler, repository, geolocationClient, logger, checks } = setup({
        providers: [createProvider({ owner: "akash1a", hostUri: "https://a.test:8443" })]
      });
      geolocationClient.resolveIp.mockResolvedValue(undefined);

      await scheduler.enrichOnlineProviders();

      expect(geolocationClient.getLocation).not.toHaveBeenCalled();
      expect(repository.markLocationChecked).not.toHaveBeenCalled();
      expect(checks).toHaveBeenCalledWith(1, { kind: "location", outcome: "unresolved" });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "PROVIDER_LOCATION_CHECK_FAILED",
        owner: "akash1a",
        hostUri: "https://a.test:8443",
        outcome: "unresolved"
      });
    });

    it("counts a failed location lookup as an error and keeps the stored location", async () => {
      const { scheduler, repository, geolocationClient, logger, checks } = setup({
        providers: [createProvider({ owner: "akash1a", hostUri: "https://a.test:8443", ip: null })]
      });
      const error = new Error("Could not get location for ip 203.0.113.10: reserved range");
      geolocationClient.resolveIp.mockResolvedValue("203.0.113.10");
      geolocationClient.getLocation.mockRejectedValue(error);

      await scheduler.enrichOnlineProviders();

      expect(repository.updateLocation).not.toHaveBeenCalled();
      expect(checks).toHaveBeenCalledWith(1, { kind: "location", outcome: "error" });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "PROVIDER_LOCATION_CHECK_FAILED",
        owner: "akash1a",
        hostUri: "https://a.test:8443",
        outcome: "error",
        error
      });
    });

    it("keeps enriching the other providers when one of them fails", async () => {
      const { scheduler, repository, versionClient, geolocationClient } = setup({
        providers: [createProvider({ owner: "akash1a", hostUri: "https://a.test:8443" }), createProvider({ owner: "akash1b", hostUri: "https://b.test:8443" })]
      });
      versionClient.getVersions.mockImplementation(async hostUri => {
        if (hostUri === "https://a.test:8443") throw new Error("connection reset");
        return { akashVersion: "0.8.0", cosmosSdkVersion: "0.47.0" };
      });
      geolocationClient.resolveIp.mockImplementation(async hostUri => {
        if (hostUri === "https://a.test:8443") throw new Error("ENOTFOUND");
        return "203.0.113.11";
      });

      await scheduler.enrichOnlineProviders();

      expect(repository.updateVersions).toHaveBeenCalledWith("akash1b", { akashVersion: "0.8.0", cosmosSdkVersion: "0.47.0" });
      expect(repository.updateLocation).toHaveBeenCalledWith("akash1b", { ip: "203.0.113.11", ...LOCATION });
    });

    it("runs no more checks at once than the configured concurrency", async () => {
      const { scheduler, versionClient, geolocationClient } = setup({
        providers: [createProvider({ owner: "akash1a" }), createProvider({ owner: "akash1b" }), createProvider({ owner: "akash1c" })],
        concurrency: 2
      });
      let inFlight = 0;
      let maxInFlight = 0;
      const trackInFlight = async <T>(result: T) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await delay(5);
        inFlight--;
        return result;
      };
      versionClient.getVersions.mockImplementation(() => trackInFlight({ akashVersion: null, cosmosSdkVersion: null }));
      geolocationClient.resolveIp.mockImplementation(() => trackInFlight("203.0.113.10"));

      await scheduler.enrichOnlineProviders();

      expect(maxInFlight).toBe(2);
      expect(versionClient.getVersions).toHaveBeenCalledTimes(3);
      expect(geolocationClient.resolveIp).toHaveBeenCalledTimes(3);
    });

    it("skips the checks still waiting for a slot once the signal aborts", async () => {
      const { scheduler, versionClient, geolocationClient } = setup({
        providers: [createProvider({ owner: "akash1a" }), createProvider({ owner: "akash1b" })],
        concurrency: 1
      });
      const abortController = new AbortController();
      versionClient.getVersions.mockImplementation(async () => {
        abortController.abort();
        return { akashVersion: null, cosmosSdkVersion: null };
      });

      await scheduler.enrichOnlineProviders(abortController.signal);

      expect(versionClient.getVersions).toHaveBeenCalledTimes(1);
      expect(geolocationClient.resolveIp).not.toHaveBeenCalled();
    });

    it("logs how many providers it enriched", async () => {
      const { scheduler, logger } = setup({ providers: [createProvider({ owner: "akash1a" }), createProvider({ owner: "akash1b" })] });

      await scheduler.enrichOnlineProviders();

      expect(logger.info).toHaveBeenCalledWith({ event: "PROVIDER_ENRICHMENT_COMPLETE", providerCount: 2, completedInMs: expect.any(Number) });
    });

    it("logs an error instead of throwing when the online providers cannot be read", async () => {
      const { scheduler, repository, logger } = setup();
      const error = new Error("connection terminated");
      repository.findOnlineProvidersToEnrich.mockRejectedValue(error);

      await expect(scheduler.enrichOnlineProviders()).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith({ event: "PROVIDER_ENRICHMENT_ERROR", error });
      expect(logger.info).not.toHaveBeenCalled();
    });
  });

  describe("start", () => {
    it("enriches immediately and again after every interval", async () => {
      vi.useFakeTimers();
      const { scheduler, repository, config } = setup();

      scheduler.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(config.PROVIDER_ENRICHMENT_INTERVAL_MS - 1);
      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(2);
      scheduler.stop();
    });

    it("waits for the interval without holding the process open and wakes up on stop", async () => {
      vi.useFakeTimers();
      const { scheduler, timer, config } = setup();

      scheduler.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(timer.delay).toHaveBeenCalledWith(config.PROVIDER_ENRICHMENT_INTERVAL_MS, undefined, { signal: expect.any(AbortSignal), ref: false });
      const [, , options] = timer.delay.mock.calls[0] as [number, undefined, { signal: AbortSignal }];
      scheduler.stop();
      expect(options.signal.aborted).toBe(true);
    });

    it("keeps a single loop when started twice", async () => {
      vi.useFakeTimers();
      const { scheduler, repository, config } = setup();

      scheduler.start();
      scheduler.start();
      await vi.advanceTimersByTimeAsync(config.PROVIDER_ENRICHMENT_INTERVAL_MS);

      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(2);
      scheduler.stop();
    });

    it("keeps the loop going after a failed run", async () => {
      vi.useFakeTimers();
      const { scheduler, repository, config } = setup();
      repository.findOnlineProvidersToEnrich.mockRejectedValueOnce(new Error("connection terminated"));

      scheduler.start();
      await vi.advanceTimersByTimeAsync(config.PROVIDER_ENRICHMENT_INTERVAL_MS);

      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(2);
      scheduler.stop();
    });

    it("waits for a run to finish before scheduling the next one", async () => {
      vi.useFakeTimers();
      const { scheduler, repository, versionClient, config } = setup({ providers: [createProvider()] });
      versionClient.getVersions.mockImplementation(
        () => new Promise(resolve => setTimeout(() => resolve({ akashVersion: null, cosmosSdkVersion: null }), config.PROVIDER_ENRICHMENT_INTERVAL_MS))
      );

      scheduler.start();
      await vi.advanceTimersByTimeAsync(config.PROVIDER_ENRICHMENT_INTERVAL_MS);
      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(config.PROVIDER_ENRICHMENT_INTERVAL_MS);
      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(2);
      scheduler.stop();
    });
  });

  describe("stop", () => {
    it("does nothing when the loop was never started", () => {
      const { scheduler, repository } = setup();

      expect(() => scheduler.stop()).not.toThrow();
      expect(repository.findOnlineProvidersToEnrich).not.toHaveBeenCalled();
    });

    it("stops scheduling runs", async () => {
      vi.useFakeTimers();
      const { scheduler, repository, config } = setup();

      scheduler.start();
      await vi.advanceTimersByTimeAsync(0);
      scheduler.stop();
      await vi.advanceTimersByTimeAsync(config.PROVIDER_ENRICHMENT_INTERVAL_MS * 3);

      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(1);
    });

    it("does not schedule another run when stopped while a run is in progress", async () => {
      vi.useFakeTimers();
      const { scheduler, repository, versionClient, timer } = setup({ providers: [createProvider()] });
      versionClient.getVersions.mockImplementation(async () => {
        scheduler.stop();
        return { akashVersion: null, cosmosSdkVersion: null };
      });

      scheduler.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(1);
      expect(timer.delay).not.toHaveBeenCalled();
    });

    it("can be restarted after being stopped", async () => {
      vi.useFakeTimers();
      const { scheduler, repository } = setup();

      scheduler.start();
      await vi.advanceTimersByTimeAsync(0);
      scheduler.stop();
      scheduler.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(2);
      scheduler.stop();
    });
  });

  describe("dispose", () => {
    it("stops the loop", async () => {
      vi.useFakeTimers();
      const { scheduler, repository, config } = setup();

      scheduler.start();
      await vi.advanceTimersByTimeAsync(0);
      scheduler.dispose();
      await vi.advanceTimersByTimeAsync(config.PROVIDER_ENRICHMENT_INTERVAL_MS * 2);

      expect(repository.findOnlineProvidersToEnrich).toHaveBeenCalledTimes(1);
    });
  });

  function setup(input: { providers?: ProviderToEnrich[]; concurrency?: number } = {}) {
    const repository = mock<ProviderInventoryRepository>();
    repository.findOnlineProvidersToEnrich.mockResolvedValue(input.providers ?? []);
    repository.updateVersions.mockResolvedValue();
    repository.updateLocation.mockResolvedValue();
    repository.markLocationChecked.mockResolvedValue();

    const versionClient = mock<ProviderVersionClient>();
    versionClient.getVersions.mockResolvedValue({ akashVersion: "0.6.4", cosmosSdkVersion: "0.45.16" });

    const geolocationClient = mock<IpGeolocationClient>();
    geolocationClient.resolveIp.mockResolvedValue("203.0.113.10");
    geolocationClient.getLocation.mockResolvedValue(LOCATION);

    const timer = mock<TimerService>();
    timer.delay.mockImplementation(delayHonoringSignal);
    const config = mock<EnvConfig>({
      PROVIDER_ENRICHMENT_INTERVAL_MS: 30 * 60 * 1000,
      PROVIDER_ENRICHMENT_CONCURRENCY: input.concurrency ?? 10
    });
    const logger = mock<ReturnType<LoggerFactory>>();
    const loggerFactory = vi.fn<LoggerFactory>(() => logger);
    const checks = vi.spyOn(providerEnrichmentChecks, "add");

    const scheduler = new ProviderEnrichmentSchedulerService(repository, versionClient, geolocationClient, timer, config, loggerFactory);

    return { scheduler, repository, versionClient, geolocationClient, timer, config, logger, loggerFactory, checks };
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

function createProvider(overrides: Partial<ProviderToEnrich> = {}): ProviderToEnrich {
  return {
    owner: "akash1owner",
    hostUri: "https://provider.test:8443",
    ip: null,
    ...overrides
  };
}
