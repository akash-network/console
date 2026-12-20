import type { LoggerService } from "@akashnetwork/logging";
import { inject, singleton } from "tsyringe";

import { summarizeProviderDay } from "@src/domain/provider-day-summary/provider-day-summary";
import type { EnvConfig } from "@src/providers/app-config.provider";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import { LOGGER_FACTORY } from "@src/providers/logger-factory.provider";
import { ProviderDailyStatsRepository } from "@src/repositories/provider-daily-stats/provider-daily-stats.repository";
import { TimerService } from "@src/services/timer/timer.service";

@singleton()
export class ProviderDailyStatsRecorderService {
  readonly #repository: ProviderDailyStatsRepository;
  readonly #timer: TimerService;
  readonly #config: EnvConfig;
  readonly #logger: LoggerService;
  #abortController: AbortController | null = null;

  constructor(
    repository: ProviderDailyStatsRepository,
    timer: TimerService,
    @inject(APP_CONFIG) config: EnvConfig,
    @inject(LOGGER_FACTORY) loggerFactory: LoggerFactory
  ) {
    this.#repository = repository;
    this.#timer = timer;
    this.#config = config;
    this.#logger = loggerFactory({ context: "ProviderDailyStatsRecorder" });
  }

  start(): void {
    if (this.#abortController) return;
    this.#abortController = new AbortController();
    void this.#runRecordingLoop(this.#abortController.signal);
  }

  stop(): void {
    this.#abortController?.abort();
    this.#abortController = null;
  }

  dispose(): void {
    this.stop();
  }

  async recordToday(): Promise<void> {
    const recordedAt = new Date();
    const date = recordedAt.toISOString().slice(0, 10);
    try {
      const providers = await this.#repository.findProvidersToRecord();
      await this.#repository.recordDay({
        date,
        recordedAt,
        providers: providers.map(provider => ({ owner: provider.owner, hostUri: provider.hostUri, ...summarizeProviderDay(provider.inventory) }))
      });

      this.#logger.info({ event: "PROVIDER_DAILY_STATS_RECORDED", date, providerCount: providers.length, completedInMs: Date.now() - recordedAt.getTime() });
    } catch (error) {
      this.#logger.error({ event: "PROVIDER_DAILY_STATS_ERROR", date, error });
    }
  }

  async #runRecordingLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await this.recordToday();
      if (signal.aborted) break;
      await this.#timer.delay(this.#config.PROVIDER_DAILY_STATS_INTERVAL_MS, undefined, { signal, ref: false }).catch(() => undefined);
    }
  }
}
