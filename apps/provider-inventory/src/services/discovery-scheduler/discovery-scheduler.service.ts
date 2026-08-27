import type { LoggerService } from "@akashnetwork/logging";
import { inject, singleton } from "tsyringe";

import type { RedialDelayBounds } from "@src/domain/offline-provider-redial/offline-provider-redial";
import { isDueForRedial } from "@src/domain/offline-provider-redial/offline-provider-redial";
import { LONGEST_UPTIME_WINDOW_DAYS } from "@src/domain/provider-uptime/provider-uptime";
import { chunkify } from "@src/lib/generators/chunkify";
import { providersGauge } from "@src/metrics/metrics";
import type { EnvConfig } from "@src/providers/app-config.provider";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import { LOGGER_FACTORY } from "@src/providers/logger-factory.provider";
import { ProviderIncidentRepository } from "@src/repositories/provider-incident/provider-incident.repository";
import { ProviderInventoryRepository } from "@src/repositories/provider-inventory/provider-inventory.repository";
import { ChainProviderPollerService } from "@src/services/chain-provider-poller/chain-provider-poller.service";
import { StreamLifecycleManagerService } from "@src/services/stream-lifecycle-manager/stream-lifecycle-manager.service";
import type { DiscoveredChainProvider } from "@src/types/chain-provider";
import { TimerService } from "../timer/timer.service";

/** Ended incidents back to the start of the longest uptime window feed the uptime ratios, so a lower configured retention is raised to this. */
const MIN_INCIDENT_RETENTION_DAYS = LONGEST_UPTIME_WINDOW_DAYS + 1;

@singleton()
export class DiscoverySchedulerService {
  readonly #logger: LoggerService;
  readonly #poller: ChainProviderPollerService;
  readonly #repository: ProviderInventoryRepository;
  readonly #incidentRepository: ProviderIncidentRepository;
  readonly #lifecycle: StreamLifecycleManagerService;
  readonly #config: EnvConfig;
  readonly #timer: TimerService;
  readonly #redialDelayBounds: RedialDelayBounds;
  #abortController: AbortController | null = null;
  #lastIncidentCleanupAt: number | null = null;

  constructor(
    poller: ChainProviderPollerService,
    repository: ProviderInventoryRepository,
    incidentRepository: ProviderIncidentRepository,
    lifecycle: StreamLifecycleManagerService,
    timer: TimerService,
    @inject(APP_CONFIG) config: EnvConfig,
    @inject(LOGGER_FACTORY) loggerFactory: LoggerFactory
  ) {
    this.#poller = poller;
    this.#repository = repository;
    this.#incidentRepository = incidentRepository;
    this.#lifecycle = lifecycle;
    this.#timer = timer;
    this.#config = config;
    this.#redialDelayBounds = { minDelayMs: config.OFFLINE_PROVIDER_REDIAL_MIN_DELAY_MS, maxDelayMs: config.OFFLINE_PROVIDER_REDIAL_MAX_DELAY_MS };
    this.#logger = loggerFactory({ context: "DiscoveryScheduler" });
  }

  async warmUp(signal?: AbortSignal): Promise<void> {
    const startedAt = Date.now();
    let providerCount = 0;
    const EMPTY_ARRAY = Object.freeze([]) as never[];

    for await (const provider of this.#repository.streamOnlineProviders()) {
      this.#lifecycle.start(
        {
          ...provider,
          selfAttributes: EMPTY_ARRAY,
          signedAttributes: EMPTY_ARRAY,
          auditedBy: EMPTY_ARRAY,
          offlineSince: null
        },
        signal
      );
      providerCount++;
    }

    if (providerCount === 0) {
      this.#logger.info({ event: "DISCOVERY_ONLINE_WARM_UP_SKIPPED", reason: "no_known_online_providers" });
      return;
    }

    this.#logger.info({
      event: "DISCOVERY_ONLINE_WARM_UP_STARTED",
      providerCount,
      completedInMs: Date.now() - startedAt
    });
  }

  start(): void {
    if (this.#abortController) return;
    this.#abortController = new AbortController();
    void this.#runDiscoveryLoop(this.#abortController.signal);
  }

  stop(): void {
    if (this.#abortController) {
      this.#abortController.abort();
      this.#abortController = null;
    }
  }

  dispose(): void {
    this.stop();
  }

  async discoverProviders(signal?: AbortSignal): Promise<void> {
    return await this.#runDiscoveryTick(signal);
  }

  async #runDiscoveryTick(signal?: AbortSignal): Promise<void> {
    try {
      const watchedProviders = this.#lifecycle.getRegistry();
      const storedOwners = await this.#repository.findAllOwners();
      const providersToStop = new Set([...watchedProviders.keys(), ...storedOwners]);

      this.#logger.info({ event: "DISCOVERY_TICK_START", watchedProviders: watchedProviders.size });

      const startedAt = Date.now();
      let startedProvidersCount = 0;
      let restartedProvidersCount = 0;
      let totalProviders = 0;
      let deadProvidersCount = 0;
      let reverifiedProvidersCount = 0;
      for await (const providers of this.#poller.poll({ signal, batchSize: 500 })) {
        if (signal?.aborted) break;

        // important to upsert before starting new stream,
        // otherwise stream will have nothing to update in the db
        const [updatedProviders, openIncidentPerProvider] = await Promise.all([
          this.#upsertProviders(providers),
          this.#incidentRepository.getOpenIncidents(providers.map(p => p.owner))
        ]);
        for (const provider of providers) {
          totalProviders++;
          // The provider is still registered on-chain this tick, so it must never be treated as "gone"
          // and stopped+deleted. Only providers absent from the poll remain in providersToStop. Deleting
          // its inventory row / closing its incident here would erase the very state dead-detection relies
          // on, causing a dead provider to re-appear as brand-new (re-inserted == "updated") next tick.
          providersToStop.delete(provider.owner);

          const observedProvider = watchedProviders.get(provider.owner);
          const openIncident = openIncidentPerProvider.get(provider.owner);

          const isOfflineWithUnchangedRecord = !!openIncident && !updatedProviders?.has(provider.owner);

          if (isOfflineWithUnchangedRecord && Date.now() - openIncident.startedAt.getTime() >= this.#config.DEAD_PROVIDER_UPDATED_THRESHOLD_MS) {
            deadProvidersCount++;
          }

          if (isOfflineWithUnchangedRecord && !observedProvider) {
            if (isDueForRedial(openIncident, this.#redialDelayBounds, Date.now())) {
              this.#logger.debug({ event: "DISCOVERY_REDIAL_OFFLINE_PROVIDER", owner: provider.owner, lastAttemptAt: openIncident.lastAttemptAt });
              void this.#lifecycle.start({ ...provider, offlineSince: openIncident.startedAt }, signal);
              reverifiedProvidersCount++;
            } else {
              this.#logger.debug({ event: "DISCOVERY_SKIP_PROVIDER", owner: provider.owner, reason: "offline provider is backing off" });
            }
            continue;
          }

          if (!observedProvider) {
            if (updatedProviders) {
              void this.#lifecycle.start({ ...provider, offlineSince: openIncident?.startedAt ?? null }, signal);
              startedProvidersCount++;
            }
          } else if (observedProvider.hostUri !== provider.hostUri) {
            void this.#lifecycle.restart({ ...provider, offlineSince: openIncident?.startedAt ?? null }, signal);
            restartedProvidersCount++;
          }
        }
      }

      const stoppedCount = await this.#stopProvidersGoneFromChain(providersToStop, totalProviders, signal);

      this.#logger.info({
        event: "DISCOVERY_TICK_COMPLETE",
        stoppedCount,
        startedCount: startedProvidersCount,
        restartedCount: restartedProvidersCount,
        reverifiedCount: reverifiedProvidersCount,
        completedInMs: Date.now() - startedAt
      });

      await this.#lifecycle.waitForPendingConnections();

      if (!signal?.aborted) {
        providersGauge.record(totalProviders, { state: "total" });
        providersGauge.record(deadProvidersCount, { state: "dead" });
      }

      this.#logger.info({
        event: "DISCOVERY_PROVIDERS_INVENTORY_CONNECTED",
        connectedCount: this.#lifecycle.getRegistry().size,
        stoppedCount,
        startedCount: startedProvidersCount,
        restartedCount: restartedProvidersCount,
        reverifiedCount: reverifiedProvidersCount,
        completedInMs: Date.now() - startedAt
      });
    } catch (error) {
      this.#logger.error({ event: "DISCOVERY_TICK_ERROR", error });
    }

    if (!signal?.aborted) {
      await this.#cleanupOldIncidents();
    }
  }

  /** An empty poll reads as a failed poll, not as every provider having left the chain. */
  async #stopProvidersGoneFromChain(providersToStop: Set<string>, polledCount: number, signal?: AbortSignal): Promise<number> {
    if (polledCount === 0) {
      if (!signal?.aborted) {
        this.#logger.warn({ event: "DISCOVERY_STOP_SKIPPED_EMPTY_POLL", knownProviderCount: providersToStop.size });
      }
      return 0;
    }

    let stoppedCount = 0;
    for (const chunk of chunkify(providersToStop, 100)) {
      if (signal?.aborted) break;
      await this.#lifecycle.stopAndDelete(chunk as string[]);
      stoppedCount += chunk.length;
    }

    return stoppedCount;
  }

  async #cleanupOldIncidents(): Promise<void> {
    const now = Date.now();
    if (this.#lastIncidentCleanupAt !== null && now - this.#lastIncidentCleanupAt < this.#config.INCIDENT_CLEANUP_INTERVAL_MS) {
      return;
    }

    const retentionDays = Math.max(this.#config.INCIDENT_RETENTION_DAYS, MIN_INCIDENT_RETENTION_DAYS);
    try {
      const deletedCount = await this.#incidentRepository.deleteEndedBefore(retentionDays);
      this.#lastIncidentCleanupAt = now;
      this.#logger.info({ event: "DISCOVERY_INCIDENTS_CLEANUP", retentionDays, deletedCount });
    } catch (error) {
      this.#logger.error({ event: "DISCOVERY_INCIDENTS_CLEANUP_ERROR", retentionDays, error });
    }
  }

  async #runDiscoveryLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await this.#runDiscoveryTick(signal);
      if (signal.aborted) break;
      await this.#timer.delay(this.#config.DISCOVERY_INTERVAL_MS, undefined, { signal, ref: false }).catch(() => undefined);
    }
  }

  async #upsertProviders(providers: DiscoveredChainProvider[]) {
    const owners = providers.map(p => p.owner);
    let updatedProviders: Awaited<ReturnType<ProviderInventoryRepository["bulkUpsertProviders"]>>;
    try {
      updatedProviders = await this.#repository.bulkUpsertProviders(providers);
      this.#logger.debug({ event: "UPSERT_PROVIDERS_UPSERTED", owners });
    } catch (error) {
      this.#logger.error({ event: "UPSERT_PROVIDERS_ERROR", owners, error });
      return null;
    }

    try {
      await this.#repository.bulkUpdateVerification(providers);
    } catch (error) {
      this.#logger.error({ event: "UPSERT_PROVIDER_VERIFICATION_ERROR", owners, error });
    }

    return new Set(updatedProviders.map(p => p.owner));
  }
}
