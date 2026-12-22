import type { LoggerService } from "@akashnetwork/logging";
import { Sema } from "async-sema";
import { inject, singleton } from "tsyringe";

import { isForbiddenAddressError, isPrivateAddress } from "@src/lib/private-network/private-network";
import type { EnrichmentKind, EnrichmentOutcome } from "@src/metrics/metrics";
import { providerEnrichmentChecks } from "@src/metrics/metrics";
import type { EnvConfig } from "@src/providers/app-config.provider";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import { LOGGER_FACTORY } from "@src/providers/logger-factory.provider";
import { ProviderInventoryRepository } from "@src/repositories/provider-inventory/provider-inventory.repository";
import { IpGeolocationClient } from "@src/services/ip-geolocation-client/ip-geolocation-client.service";
import { ProviderVersionClient } from "@src/services/provider-version-client/provider-version-client.service";
import { TimerService } from "@src/services/timer/timer.service";
import type { ProviderToEnrich } from "@src/types/provider-enrichment";

@singleton()
export class ProviderEnrichmentSchedulerService {
  readonly #repository: ProviderInventoryRepository;
  readonly #versionClient: ProviderVersionClient;
  readonly #geolocationClient: IpGeolocationClient;
  readonly #timer: TimerService;
  readonly #config: EnvConfig;
  readonly #logger: LoggerService;
  #abortController: AbortController | null = null;

  constructor(
    repository: ProviderInventoryRepository,
    versionClient: ProviderVersionClient,
    geolocationClient: IpGeolocationClient,
    timer: TimerService,
    @inject(APP_CONFIG) config: EnvConfig,
    @inject(LOGGER_FACTORY) loggerFactory: LoggerFactory
  ) {
    this.#repository = repository;
    this.#versionClient = versionClient;
    this.#geolocationClient = geolocationClient;
    this.#timer = timer;
    this.#config = config;
    this.#logger = loggerFactory({ context: "ProviderEnrichmentScheduler" });
  }

  start(): void {
    if (this.#abortController) return;
    this.#abortController = new AbortController();
    void this.#runEnrichmentLoop(this.#abortController.signal);
  }

  stop(): void {
    this.#abortController?.abort();
    this.#abortController = null;
  }

  dispose(): void {
    this.stop();
  }

  async enrichOnlineProviders(signal?: AbortSignal): Promise<void> {
    const startedAt = Date.now();
    try {
      const providers = await this.#repository.findOnlineProvidersToEnrich();
      const slots = new Sema(this.#config.PROVIDER_ENRICHMENT_CONCURRENCY);
      const runInSlot = async (task: () => Promise<void>) => {
        await slots.acquire();
        try {
          if (!signal?.aborted) await task();
        } finally {
          slots.release();
        }
      };

      await Promise.all(providers.flatMap(provider => [runInSlot(() => this.#refreshVersions(provider)), runInSlot(() => this.#refreshLocation(provider))]));

      this.#logger.info({ event: "PROVIDER_ENRICHMENT_COMPLETE", providerCount: providers.length, completedInMs: Date.now() - startedAt });
    } catch (error) {
      this.#logger.error({ event: "PROVIDER_ENRICHMENT_ERROR", error });
    }
  }

  async #runEnrichmentLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await this.enrichOnlineProviders(signal);
      if (signal.aborted) break;
      await this.#timer.delay(this.#config.PROVIDER_ENRICHMENT_INTERVAL_MS, undefined, { signal, ref: false }).catch(() => undefined);
    }
  }

  async #refreshVersions(provider: ProviderToEnrich): Promise<void> {
    try {
      const versions = await this.#versionClient.getVersions(provider.hostUri);
      await this.#repository.updateVersions(provider.owner, versions);
      this.#recordCheck("version", "updated");
    } catch (error) {
      this.#recordFailure("version", provider, isForbiddenAddressError(error) ? "refused" : "error", { error });
    }
  }

  async #refreshLocation(provider: ProviderToEnrich): Promise<void> {
    try {
      const ip = await this.#geolocationClient.resolveIp(provider.hostUri);

      if (!ip) {
        this.#recordFailure("location", provider, "unresolved");
      } else if (isPrivateAddress(ip)) {
        this.#recordFailure("location", provider, "refused", { ip });
      } else if (ip === provider.ip) {
        await this.#repository.markLocationChecked(provider.owner);
        this.#recordCheck("location", "unchanged");
      } else {
        const location = await this.#geolocationClient.getLocation(ip);
        await this.#repository.updateLocation(provider.owner, { ip, ...location });
        this.#recordCheck("location", "updated");
      }
    } catch (error) {
      this.#recordFailure("location", provider, "error", { error });
    }
  }

  #recordCheck(kind: EnrichmentKind, outcome: EnrichmentOutcome): void {
    providerEnrichmentChecks.add(1, { kind, outcome });
  }

  #recordFailure(kind: EnrichmentKind, provider: ProviderToEnrich, outcome: EnrichmentOutcome, details: { error?: unknown; ip?: string } = {}): void {
    this.#recordCheck(kind, outcome);
    this.#logger.warn({
      event: kind === "version" ? "PROVIDER_VERSION_CHECK_FAILED" : "PROVIDER_LOCATION_CHECK_FAILED",
      owner: provider.owner,
      hostUri: provider.hostUri,
      outcome,
      ...details
    });
  }
}
