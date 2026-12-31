import createError from "http-errors";
import { singleton } from "tsyringe";

import type { ProviderUptimeDetailResponse, ProviderUptimeListResponse } from "@src/http-schemas/provider-uptime.schema";
import { ProviderUptimeService } from "@src/services/provider-uptime/provider-uptime.service";

@singleton()
export class ProviderUptimeController {
  readonly #uptimeService: ProviderUptimeService;

  constructor(uptimeService: ProviderUptimeService) {
    this.#uptimeService = uptimeService;
  }

  async listUptimes(): Promise<ProviderUptimeListResponse> {
    return { providers: await this.#uptimeService.findAll() };
  }

  async getUptime(owner: string): Promise<ProviderUptimeDetailResponse> {
    const uptime = await this.#uptimeService.findOne(owner);

    if (!uptime) {
      throw createError(404, `Provider ${owner} is not in the inventory`);
    }

    return {
      ...uptime,
      timeline: uptime.timeline.map(point => ({ checkDate: point.checkDate.toISOString(), isOnline: point.isOnline }))
    };
  }
}
