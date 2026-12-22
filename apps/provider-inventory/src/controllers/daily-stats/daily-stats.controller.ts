import { singleton } from "tsyringe";

import type { GpuDailyStatsRequest, GpuDailyStatsResponse, ProviderDailyStatsRequest, ProviderDailyStatsResponse } from "@src/http-schemas/daily-stats.schema";
import { ProviderDailyStatsRepository } from "@src/repositories/provider-daily-stats/provider-daily-stats.repository";

@singleton()
export class DailyStatsController {
  readonly #repository: ProviderDailyStatsRepository;

  constructor(repository: ProviderDailyStatsRepository) {
    this.#repository = repository;
  }

  async getProviderDailyStats(request: ProviderDailyStatsRequest): Promise<ProviderDailyStatsResponse> {
    return { data: await this.#repository.findProviderDailyTotals(request) };
  }

  async getGpuDailyStats(request: GpuDailyStatsRequest): Promise<GpuDailyStatsResponse> {
    return { data: await this.#repository.findGpuDailyTotals(request) };
  }
}
