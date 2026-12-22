import { singleton } from "tsyringe";

import type { ProviderUptime, UptimeCheckPoint } from "@src/domain/provider-uptime/provider-uptime";
import { buildUptimeTimeline, calculateUptime, getUptimeHistoryStart } from "@src/domain/provider-uptime/provider-uptime";
import { ProviderIncidentRepository } from "@src/repositories/provider-incident/provider-incident.repository";

export interface OwnedProviderUptime extends ProviderUptime {
  owner: string;
}

export interface ProviderUptimeWithTimeline extends OwnedProviderUptime {
  timeline: UptimeCheckPoint[];
}

@singleton()
export class ProviderUptimeService {
  readonly #incidentRepository: ProviderIncidentRepository;

  constructor(incidentRepository: ProviderIncidentRepository) {
    this.#incidentRepository = incidentRepository;
  }

  async findAll(): Promise<OwnedProviderUptime[]> {
    const now = new Date();
    const histories = await this.#incidentRepository.findIncidentHistories({ since: getUptimeHistoryStart(now), until: now });

    return histories.map(history => ({ owner: history.owner, ...calculateUptime(history, now) }));
  }

  async findOne(owner: string): Promise<ProviderUptimeWithTimeline | null> {
    const now = new Date();
    const [history] = await this.#incidentRepository.findIncidentHistories({ since: getUptimeHistoryStart(now), until: now, owner });
    if (!history) return null;

    return { owner: history.owner, ...calculateUptime(history, now), timeline: buildUptimeTimeline(history, now) };
  }
}
