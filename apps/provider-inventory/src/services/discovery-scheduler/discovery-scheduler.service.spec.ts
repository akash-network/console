import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { providersGauge } from "@src/metrics/metrics";
import type { EnvConfig } from "@src/providers/app-config.provider";
import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import type { OpenIncident, ProviderIncidentRepository } from "@src/repositories/provider-incident/provider-incident.repository";
import type { ProviderInventory, ProviderInventoryRepository } from "@src/repositories/provider-inventory/provider-inventory.repository";
import type { ChainProviderPollerService } from "@src/services/chain-provider-poller/chain-provider-poller.service";
import type { StreamLifecycleManagerService } from "@src/services/stream-lifecycle-manager/stream-lifecycle-manager.service";
import type { DiscoveredChainProvider } from "@src/types/chain-provider";
import type { TimerService } from "../timer/timer.service";
import { DiscoverySchedulerService } from "./discovery-scheduler.service";

const DEAD_PROVIDER_UPDATED_THRESHOLD_MS = 10 * 24 * 60 * 60 * 1000;
const ONE_MINUTE = 60 * 1000;
const OFFLINE_PROVIDER_REDIAL_MIN_DELAY_MS = ONE_MINUTE;
const OFFLINE_PROVIDER_REDIAL_MAX_DELAY_MS = 120 * ONE_MINUTE;

describe(DiscoverySchedulerService.name, () => {
  beforeEach(() => {
    vi.useFakeTimers().setTimerTickMode("nextTimerAsync");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires the first tick immediately on start", async () => {
    const { poller } = setup();

    await vi.advanceTimersByTimeAsync(0);

    expect(poller.poll).toHaveBeenCalledTimes(1);
  });

  it("schedules subsequent ticks via recursive setTimeout after each tick completes", async () => {
    const { poller, config } = setup();

    await vi.advanceTimersByTimeAsync(0);
    expect(poller.poll).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(config.DISCOVERY_INTERVAL_MS);
    expect(poller.poll).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(config.DISCOVERY_INTERVAL_MS);
    expect(poller.poll).toHaveBeenCalledTimes(3);
  });

  it("never uses setInterval", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");

    setup();
    await vi.advanceTimersByTimeAsync(0);

    expect(setIntervalSpy).not.toHaveBeenCalled();
    setIntervalSpy.mockRestore();
  });

  it("does not overlap ticks when a tick is slow", async () => {
    const pollDuration = 1_200_000;
    const { poller, config } = setup({ pollDelay: () => pollDuration });

    await vi.advanceTimersByTimeAsync(0);
    expect(poller.poll).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(config.DISCOVERY_INTERVAL_MS);
    expect(poller.poll).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(pollDuration - config.DISCOVERY_INTERVAL_MS);
    expect(poller.poll).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(config.DISCOVERY_INTERVAL_MS);
    expect(poller.poll).toHaveBeenCalledTimes(2);
  });

  it("upserts attributes and starts a stream for a brand-new provider", async () => {
    const fresh = createProvider({ owner: "fresh", hostUri: "https://fresh:8443" });
    const { writer, lifecycle } = setup({ providers: [fresh] });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.getRegistry).toHaveBeenCalled();
    expect(writer.bulkUpsertProviders).toHaveBeenCalledWith([fresh]);
    expect(writer.bulkUpdateVerification).toHaveBeenCalledWith([fresh]);
    expect(lifecycle.start).toHaveBeenCalledWith({ ...fresh, offlineSince: null }, expect.any(AbortSignal));
  });

  it("forwards the provider's offline-since timestamp to lifecycle.start", async () => {
    const offline = createProvider({ owner: "offline", hostUri: "https://offline:8443" });
    const offlineSince = new Date(Date.now() - OFFLINE_PROVIDER_REDIAL_MIN_DELAY_MS);
    const { lifecycle } = setup({ providers: [offline], openIncidents: openIncidents({ offline: { startedAt: offlineSince, lastAttemptAt: offlineSince } }) });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.start).toHaveBeenCalledWith({ ...offline, offlineSince }, expect.any(AbortSignal));
  });

  it("backs off an offline provider for as long as its outage had lasted at the last attempt", async () => {
    const offline = createProvider({ owner: "offline", hostUri: "https://offline:8443" });
    const startedAt = new Date(Date.now() - 40 * ONE_MINUTE);
    const lastAttemptAt = new Date(Date.now() - 10 * ONE_MINUTE);
    const { lifecycle, logger } = setup({ providers: [offline], openIncidents: openIncidents({ offline: { startedAt, lastAttemptAt } }) });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.start).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith({ event: "DISCOVERY_SKIP_PROVIDER", owner: "offline", reason: "offline provider is backing off" });
  });

  it("redials an offline provider once its backoff has elapsed", async () => {
    const offline = createProvider({ owner: "offline", hostUri: "https://offline:8443" });
    const startedAt = new Date(Date.now() - 40 * ONE_MINUTE);
    const lastAttemptAt = new Date(Date.now() - 30 * ONE_MINUTE);
    const { lifecycle, logger } = setup({ providers: [offline], openIncidents: openIncidents({ offline: { startedAt, lastAttemptAt } }) });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.start).toHaveBeenCalledWith({ ...offline, offlineSince: startedAt }, expect.any(AbortSignal));
    expect(logger.debug).toHaveBeenCalledWith({ event: "DISCOVERY_REDIAL_OFFLINE_PROVIDER", owner: "offline", lastAttemptAt });
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_TICK_COMPLETE", reverifiedCount: 1, startedCount: 0 }));
  });

  it("records offline providers past the dead threshold as dead", async () => {
    const recordGauge = vi.spyOn(providersGauge, "record");
    const deadStartedAt = new Date(Date.now() - DEAD_PROVIDER_UPDATED_THRESHOLD_MS);
    const recentStartedAt = new Date(Date.now() - DEAD_PROVIDER_UPDATED_THRESHOLD_MS + 1_000);
    setup({
      providers: [
        createProvider({ owner: "dead" }),
        createProvider({ owner: "dead-too" }),
        createProvider({ owner: "recent" }),
        createProvider({ owner: "changed" })
      ],
      openIncidents: openIncidents({
        dead: { startedAt: deadStartedAt },
        "dead-too": { startedAt: deadStartedAt },
        recent: { startedAt: recentStartedAt },
        changed: { startedAt: deadStartedAt }
      }),
      changedOwners: ["changed"]
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(recordGauge).toHaveBeenCalledWith(2, { state: "dead" });
    recordGauge.mockRestore();
  });

  it("still redials a due offline provider when upserting the chain records fails", async () => {
    const offline = createProvider({ owner: "offline", hostUri: "https://offline:8443" });
    const startedAt = new Date(Date.now() - 40 * ONE_MINUTE);
    const { writer, lifecycle } = setup({ providers: [offline], openIncidents: openIncidents({ offline: { startedAt, lastAttemptAt: startedAt } }) });
    writer.bulkUpsertProviders.mockRejectedValueOnce(new Error("DB down"));

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.start).toHaveBeenCalledWith({ ...offline, offlineSince: startedAt }, expect.any(AbortSignal));
  });

  it("restarts an observed provider without an open incident as online when its hostUri changes", async () => {
    const updated = createProvider({ owner: "moving", hostUri: "https://new:8443" });
    const { lifecycle } = setup({ providers: [updated], watched: new Map([["moving", { hostUri: "https://old:8443" }]]) });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.restart).toHaveBeenCalledWith({ ...updated, offlineSince: null }, expect.any(AbortSignal));
  });

  it("skips a dead provider that was dialled within the retry interval", async () => {
    const dead = createProvider({ owner: "dead", hostUri: "https://dead:8443" });
    const startedAt = new Date(Date.now() - DEAD_PROVIDER_UPDATED_THRESHOLD_MS - 1_000);
    const { lifecycle, logger } = setup({
      providers: [dead],
      openIncidents: openIncidents({ dead: { startedAt, lastAttemptAt: new Date(Date.now() - 60_000) } })
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.start).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_SKIP_PROVIDER", owner: "dead" }));
  });

  it("re-verifies a dead provider that has not been dialled for the retry interval", async () => {
    const dead = createProvider({ owner: "dead", hostUri: "https://dead:8443" });
    const startedAt = new Date(Date.now() - DEAD_PROVIDER_UPDATED_THRESHOLD_MS - 1_000);
    const lastAttemptAt = new Date(Date.now() - OFFLINE_PROVIDER_REDIAL_MAX_DELAY_MS - 1_000);
    const { lifecycle, logger } = setup({ providers: [dead], openIncidents: openIncidents({ dead: { startedAt, lastAttemptAt } }) });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.start).toHaveBeenCalledWith({ ...dead, offlineSince: startedAt }, expect.any(AbortSignal));
    expect(logger.debug).toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_REDIAL_OFFLINE_PROVIDER", owner: "dead" }));
  });

  it("does not re-verify a dead provider that is already being dialled", async () => {
    const dead = createProvider({ owner: "dead", hostUri: "https://dead:8443" });
    const startedAt = new Date(Date.now() - DEAD_PROVIDER_UPDATED_THRESHOLD_MS - 1_000);
    const lastAttemptAt = new Date(Date.now() - OFFLINE_PROVIDER_REDIAL_MAX_DELAY_MS - 1_000);
    const { lifecycle } = setup({
      providers: [dead],
      watched: new Map([["dead", { hostUri: "https://dead:8443" }]]),
      openIncidents: openIncidents({ dead: { startedAt, lastAttemptAt } })
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.start).not.toHaveBeenCalled();
  });

  it("retries a dead provider instead of skipping it when its on-chain record changed this tick", async () => {
    const dead = createProvider({ owner: "dead", hostUri: "https://dead:8443" });
    const offlineSince = new Date(Date.now() - DEAD_PROVIDER_UPDATED_THRESHOLD_MS - 1_000);
    const { writer, lifecycle, logger } = setup({ providers: [dead], openIncidents: openIncidents({ dead: { startedAt: offlineSince } }) });
    writer.bulkUpsertProviders.mockResolvedValue([{ owner: dead.owner }]);

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.start).toHaveBeenCalledWith({ ...dead, offlineSince }, expect.any(AbortSignal));
    expect(logger.debug).not.toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_SKIP_PROVIDER" }));
  });

  it("starts a provider that has no open incident instead of flagging it dead", async () => {
    // dead detection keys off open incidents only — a provider with no open incident is never skipped,
    // regardless of how stale its inventory row is
    const provider = createProvider({ owner: "healthy", hostUri: "https://healthy:8443" });
    const { lifecycle, logger } = setup({ providers: [provider], openIncidents: new Map() });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.start).toHaveBeenCalledWith({ ...provider, offlineSince: null }, expect.any(AbortSignal));
    expect(logger.debug).not.toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_SKIP_PROVIDER" }));
  });

  it("does not stop-and-delete a dead provider that is still registered on-chain", async () => {
    // A dead provider is still on-chain, so its inventory row and open incident must be preserved.
    // Deleting them (via stopAndDelete) would reset dead-detection and re-monitor it as brand-new next tick.
    const dead = createProvider({ owner: "dead", hostUri: "https://dead:8443" });
    const startedAt = new Date(Date.now() - DEAD_PROVIDER_UPDATED_THRESHOLD_MS - 1_000);
    const { lifecycle } = setup({
      providers: [dead],
      watched: new Map([["dead", { hostUri: "https://dead:8443" }]]),
      openIncidents: openIncidents({ dead: { startedAt, lastAttemptAt: new Date(Date.now() - 60_000) } })
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.start).not.toHaveBeenCalled();
    expect(lifecycle.stopAndDelete).not.toHaveBeenCalled();
  });

  it("stops and deletes a watched provider that is no longer returned by the poller", async () => {
    const stillOnChain = createProvider({ owner: "alive", hostUri: "https://alive:8443" });
    const { lifecycle } = setup({
      providers: [stillOnChain],
      watched: new Map([
        ["alive", { hostUri: "https://alive:8443" }],
        ["gone", { hostUri: "https://gone:8443" }]
      ])
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.stopAndDelete).toHaveBeenCalledWith(["gone"]);
  });

  it("stops and deletes an unwatched provider the inventory knows about once the poller stops returning it", async () => {
    const stillOnChain = createProvider({ owner: "alive", hostUri: "https://alive:8443" });
    const { lifecycle } = setup({ providers: [stillOnChain], knownOwners: ["alive", "gone"] });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.stopAndDelete).toHaveBeenCalledWith(["gone"]);
  });

  it("keeps every known provider when the poll returns no providers at all", async () => {
    const { lifecycle, logger } = setup({
      providers: [],
      knownOwners: ["alive", "gone"],
      watched: new Map([["alive", { hostUri: "https://alive:8443" }]])
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.stopAndDelete).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_STOP_SKIPPED_EMPTY_POLL" }));
  });

  it("stops and deletes gone providers when a tick runs without an abort signal", async () => {
    const stillOnChain = createProvider({ owner: "alive", hostUri: "https://alive:8443" });
    const { scheduler, lifecycle } = setup({ providers: [stillOnChain], knownOwners: ["alive", "gone"], autoStart: false });

    await scheduler.discoverProviders();

    expect(lifecycle.stopAndDelete).toHaveBeenCalledWith(["gone"]);
  });

  it("warns about an empty poll when a tick runs without an abort signal", async () => {
    const { scheduler, lifecycle, logger } = setup({ providers: [], knownOwners: ["alive"], autoStart: false });

    await scheduler.discoverProviders();

    expect(lifecycle.stopAndDelete).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_STOP_SKIPPED_EMPTY_POLL" }));
  });

  it("stays quiet about an empty poll when the tick itself was aborted", async () => {
    const { scheduler, lifecycle, logger } = setup({ providers: [], knownOwners: ["alive"], autoStart: false });
    const controller = new AbortController();
    controller.abort();

    await scheduler.discoverProviders(controller.signal);

    expect(lifecycle.stopAndDelete).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_STOP_SKIPPED_EMPTY_POLL" }));
  });

  it("stops deleting gone providers as soon as the tick is aborted", async () => {
    const stillOnChain = createProvider({ owner: "alive", hostUri: "https://alive:8443" });
    const goneOwners = Array.from({ length: 150 }, (_, index) => `gone-${index}`);
    const { scheduler, lifecycle } = setup({ providers: [stillOnChain], knownOwners: ["alive", ...goneOwners], autoStart: false });
    const controller = new AbortController();
    lifecycle.stopAndDelete.mockImplementation(async () => {
      controller.abort();
    });

    await scheduler.discoverProviders(controller.signal);

    expect(lifecycle.stopAndDelete).toHaveBeenCalledTimes(1);
  });

  it("reports only the providers it managed to stop when the tick is aborted mid-cleanup", async () => {
    const stillOnChain = createProvider({ owner: "alive", hostUri: "https://alive:8443" });
    const goneOwners = Array.from({ length: 150 }, (_, index) => `gone-${index}`);
    const { scheduler, logger, lifecycle } = setup({ providers: [stillOnChain], knownOwners: ["alive", ...goneOwners], autoStart: false });
    const controller = new AbortController();
    lifecycle.stopAndDelete.mockImplementation(async () => {
      controller.abort();
    });

    await scheduler.discoverProviders(controller.signal);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_TICK_COMPLETE", stoppedCount: 100 }));
  });

  it("forwards the offline-since timestamp to lifecycle.restart when an observed provider changes hostUri", async () => {
    const updated = createProvider({ owner: "moving", hostUri: "https://new:8443" });
    const offlineSince = new Date(Date.now() - 60_000);
    const { lifecycle } = setup({
      providers: [updated],
      watched: new Map([["moving", { hostUri: "https://old:8443" }]]),
      openIncidents: openIncidents({ moving: { startedAt: offlineSince } })
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycle.restart).toHaveBeenCalledWith({ ...updated, offlineSince }, expect.any(AbortSignal));
  });

  it("continues after a poll error and re-arms the next tick", async () => {
    const { poller, config, logger } = setup({ pollError: new Error("chain RPC unavailable") });

    await vi.advanceTimersByTimeAsync(0);
    expect(poller.poll).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_TICK_ERROR" }));

    await vi.advanceTimersByTimeAsync(config.DISCOVERY_INTERVAL_MS);
    expect(poller.poll).toHaveBeenCalledTimes(2);
  });

  it("logs and does not start new providers when bulkUpsertProviders throws", async () => {
    const provider = createProvider();
    const { writer, lifecycle, logger } = setup({ providers: [provider] });
    writer.bulkUpsertProviders.mockRejectedValueOnce(new Error("DB down"));

    await vi.advanceTimersByTimeAsync(0);

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "UPSERT_PROVIDERS_ERROR", owners: [provider.owner] }));
    expect(lifecycle.start).not.toHaveBeenCalled();
  });

  it("logs verification persistence errors without breaking provider discovery", async () => {
    const provider = createProvider();
    const { writer, lifecycle, logger } = setup({ providers: [provider] });
    writer.bulkUpdateVerification.mockRejectedValueOnce(new Error("DB update failed"));

    await vi.advanceTimersByTimeAsync(0);

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "UPSERT_PROVIDER_VERIFICATION_ERROR", owners: [provider.owner] }));
    expect(lifecycle.start).toHaveBeenCalledWith({ ...provider, offlineSince: null }, expect.any(AbortSignal));
  });

  it("prunes incidents older than the configured retention window on the first tick", async () => {
    const { incidentRepository, config } = setup();

    await vi.advanceTimersByTimeAsync(0);

    expect(incidentRepository.deleteEndedBefore).toHaveBeenCalledTimes(1);
    expect(incidentRepository.deleteEndedBefore).toHaveBeenCalledWith(config.INCIDENT_RETENTION_DAYS);
  });

  it("keeps ended incidents for the whole 30-day uptime window even when a shorter retention is configured", async () => {
    const { incidentRepository } = setup({ incidentRetentionDays: 7 });

    await vi.advanceTimersByTimeAsync(0);

    expect(incidentRepository.deleteEndedBefore).toHaveBeenCalledWith(31);
  });

  it("does not prune again on subsequent ticks within the cleanup interval", async () => {
    const { incidentRepository, config } = setup();

    await vi.advanceTimersByTimeAsync(0);
    expect(incidentRepository.deleteEndedBefore).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(config.DISCOVERY_INTERVAL_MS * 5);
    expect(incidentRepository.deleteEndedBefore).toHaveBeenCalledTimes(1);
  });

  it("prunes again once the cleanup interval has elapsed", async () => {
    const { incidentRepository, config } = setup();

    await vi.advanceTimersByTimeAsync(0);
    expect(incidentRepository.deleteEndedBefore).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(config.INCIDENT_CLEANUP_INTERVAL_MS);
    expect(incidentRepository.deleteEndedBefore).toHaveBeenCalledTimes(2);
  });

  it("still prunes incidents when the poll fails so cleanup is not blocked by a tick error", async () => {
    const { incidentRepository } = setup({ pollError: new Error("chain RPC unavailable") });

    await vi.advanceTimersByTimeAsync(0);

    expect(incidentRepository.deleteEndedBefore).toHaveBeenCalledTimes(1);
  });

  it("retries the prune on the next tick when cleanup fails rather than waiting a full interval", async () => {
    const { incidentRepository, poller, config, logger } = setup();
    incidentRepository.deleteEndedBefore.mockRejectedValueOnce(new Error("DB down"));

    await vi.advanceTimersByTimeAsync(0);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_INCIDENTS_CLEANUP_ERROR" }));

    await vi.advanceTimersByTimeAsync(config.DISCOVERY_INTERVAL_MS);
    expect(poller.poll).toHaveBeenCalledTimes(2);
    expect(incidentRepository.deleteEndedBefore).toHaveBeenCalledTimes(2);
  });

  it("stops scheduling after stop is called", async () => {
    const { scheduler, poller, config } = setup();

    await vi.advanceTimersByTimeAsync(0);
    expect(poller.poll).toHaveBeenCalledTimes(1);

    scheduler.stop();

    await vi.advanceTimersByTimeAsync(config.DISCOVERY_INTERVAL_MS * 10);
    expect(poller.poll).toHaveBeenCalledTimes(1);
  });

  it("is idempotent on multiple start calls", async () => {
    const { scheduler, poller } = setup();

    scheduler.start();
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(poller.poll).toHaveBeenCalledTimes(1);
  });

  describe("warmUp", () => {
    it("starts a stream for each owner currently marked online in the database", async () => {
      const onlineOwners: Pick<ProviderInventory, "owner" | "hostUri">[] = [
        { owner: "akash1a", hostUri: "https://a:8443" },
        { owner: "akash1b", hostUri: "https://b:8443" }
      ];
      const { scheduler, lifecycle } = setup({ onlineOwners, autoStart: false });

      await scheduler.warmUp();

      expect(lifecycle.start).toHaveBeenCalledTimes(2);
      expect(lifecycle.start).toHaveBeenCalledWith(expect.objectContaining({ owner: "akash1a", hostUri: "https://a:8443" }), undefined);
      expect(lifecycle.start).toHaveBeenCalledWith(expect.objectContaining({ owner: "akash1b", hostUri: "https://b:8443" }), undefined);
    });

    it("is a no-op when no providers are marked online (first-ever boot)", async () => {
      const { scheduler, lifecycle, logger } = setup({ onlineOwners: [], autoStart: false });

      await scheduler.warmUp();

      expect(lifecycle.start).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_ONLINE_WARM_UP_SKIPPED" }));
    });

    it("forwards the abort signal to lifecycle.start", async () => {
      const onlineOwners: Pick<ProviderInventory, "owner" | "hostUri">[] = [{ owner: "akash1a", hostUri: "https://a:8443" }];
      const { scheduler, lifecycle } = setup({ onlineOwners, autoStart: false });
      const signal = new AbortController().signal;

      await scheduler.warmUp(signal);

      expect(lifecycle.start).toHaveBeenCalledWith(expect.objectContaining({ owner: "akash1a" }), signal);
    });

    it("logs the dispatched count so operators can observe warm-up from boot logs", async () => {
      const onlineOwners: Pick<ProviderInventory, "owner" | "hostUri">[] = [
        { owner: "akash1a", hostUri: "https://a:8443" },
        { owner: "akash1b", hostUri: "https://b:8443" }
      ];
      const { scheduler, logger } = setup({ onlineOwners, autoStart: false });

      await scheduler.warmUp();

      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "DISCOVERY_ONLINE_WARM_UP_STARTED", providerCount: 2 }));
    });

    it("surfaces the failure to the bootstrap caller when the database read fails — boot is aborted, not silently degraded", async () => {
      const { scheduler, lifecycle, writer } = setup({ onlineOwners: [], autoStart: false });
      writer.streamOnlineProviders.mockReturnValueOnce(asyncIterableThatThrows(new Error("DB down")));

      await expect(scheduler.warmUp()).rejects.toThrow("DB down");

      expect(lifecycle.start).not.toHaveBeenCalled();
    });

    it("does not await connection settling — returns as soon as starts are dispatched", async () => {
      const onlineOwners: Pick<ProviderInventory, "owner" | "hostUri">[] = [{ owner: "akash1a", hostUri: "https://a:8443" }];
      const { scheduler, lifecycle } = setup({ onlineOwners, autoStart: false });

      await scheduler.warmUp();

      expect(lifecycle.start).toHaveBeenCalledTimes(1);
      expect(lifecycle.waitForPendingConnections).not.toHaveBeenCalled();
    });
  });

  function setup(input?: {
    providers?: DiscoveredChainProvider[];
    pollError?: Error;
    pollDelay?: (config: EnvConfig) => number;
    onlineOwners?: Pick<ProviderInventory, "owner" | "hostUri">[];
    autoStart?: boolean;
    watched?: Map<string, { hostUri: string }>;
    openIncidents?: Map<string, OpenIncident>;
    knownOwners?: string[];
    changedOwners?: string[];
    incidentRetentionDays?: number;
  }) {
    const poller = mock<ChainProviderPollerService>();
    const writer = mock<ProviderInventoryRepository>();
    const incidentRepository = mock<ProviderIncidentRepository>();
    const lifecycle = mock<StreamLifecycleManagerService>();
    lifecycle.getRegistry.mockReturnValue(input?.watched ?? new Map());
    lifecycle.stopAndDelete.mockResolvedValue();
    lifecycle.waitForPendingConnections.mockResolvedValue();
    writer.bulkUpsertProviders.mockResolvedValue((input?.changedOwners ?? []).map(owner => ({ owner })));
    writer.findAllOwners.mockResolvedValue(input?.knownOwners ?? []);
    incidentRepository.getOpenIncidents.mockResolvedValue(input?.openIncidents ?? new Map());
    writer.bulkUpdateVerification.mockResolvedValue();
    incidentRepository.deleteEndedBefore.mockResolvedValue(0);

    const onlineOwners = input?.onlineOwners ?? [];
    writer.streamOnlineProviders.mockReturnValue(
      (async function* () {
        for (const owner of onlineOwners) yield owner;
      })()
    );

    const logger = mock<ReturnType<LoggerFactory>>();
    const loggerFactory: LoggerFactory = () => logger;
    const config = {
      PROVIDER_INVENTORY_POSTGRES_URL: "postgres://localhost/test",
      DRIZZLE_MIGRATIONS_FOLDER: "./drizzle",
      LOG_LEVEL: "info",
      STD_OUT_LOG_FORMAT: "json",
      PORT: 3092,
      DISCOVERY_INTERVAL_MS: 600_000,
      STREAM_RECONNECT_INITIAL_DELAY_MS: 1_000,
      STREAM_RECONNECT_MAX_DELAY_MS: 300_000,
      STREAM_FIRST_MESSAGE_TIMEOUT_MS: 10_000,
      DEAD_PROVIDER_UPDATED_THRESHOLD_MS,
      OFFLINE_PROVIDER_REDIAL_MIN_DELAY_MS,
      OFFLINE_PROVIDER_REDIAL_MAX_DELAY_MS,
      REST_API_NODE_URL: "http://localhost:1317",
      INCIDENT_RETENTION_DAYS: input?.incidentRetentionDays ?? 45,
      INCIDENT_CLEANUP_INTERVAL_MS: 24 * 60 * 60 * 1000
    } as EnvConfig;

    if (input?.pollError) {
      const error = input.pollError;
      // eslint-disable-next-line require-yield
      poller.poll.mockImplementation(async function* () {
        throw error;
      });
    } else if (input?.pollDelay) {
      const delay = input.pollDelay(config);
      const providers = input?.providers ?? [];
      poller.poll.mockImplementation(async function* () {
        await new Promise<void>(resolve => {
          setTimeout(resolve, delay);
        });
        yield providers;
      });
    } else {
      const providers = input?.providers ?? [];
      poller.poll.mockImplementation(async function* () {
        yield providers;
      });
    }

    const timer = mock<TimerService>({
      delay: <T>(ms?: number, value?: T) => new Promise<T>(resolve => setTimeout(() => resolve(value as T), ms))
    });
    const scheduler = new DiscoverySchedulerService(poller, writer, incidentRepository, lifecycle, timer as unknown as TimerService, config, loggerFactory);
    if (input?.autoStart !== false) scheduler.start();

    return { scheduler, poller, writer, incidentRepository, lifecycle, config, logger };
  }
});

function asyncIterableThatThrows<T>(error: Error): AsyncGenerator<T> {
  return {
    next: () => Promise.reject(error),
    return: value => Promise.resolve({ value, done: true }),
    throw: e => Promise.reject(e),
    [Symbol.asyncIterator]() {
      return this;
    }
  } as AsyncGenerator<T>;
}

function openIncidents(byOwner: Record<string, { startedAt: Date; lastAttemptAt?: Date }>): Map<string, OpenIncident> {
  return new Map(
    Object.entries(byOwner).map(([owner, incident]) => [owner, { startedAt: incident.startedAt, lastAttemptAt: incident.lastAttemptAt ?? new Date() }])
  );
}

function createProvider(overrides?: Partial<DiscoveredChainProvider>): DiscoveredChainProvider {
  return {
    owner: "akash1abc",
    hostUri: "https://provider.example.com:8443",
    selfAttributes: [],
    signedAttributes: [],
    auditedBy: [],
    verification: {
      moduleActive: null,
      facts: {
        attestations: [],
        completeness: { attestations: false, graces: false, snapshot: false },
        graces: [],
        observedAt: "2026-08-24T12:00:00.000Z",
        observedHeight: "123",
        snapshot: null
      }
    },
    ...overrides
  };
}
