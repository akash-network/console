import { minutesToSeconds } from "date-fns";
import { QueryTypes, Sequelize } from "sequelize";
import { inject, singleton } from "tsyringe";

import { Memoize } from "@src/caching/helpers";
import { CHAIN_DB } from "@src/chain";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { ProviderConfig } from "@src/provider/providers/config.provider";
import { PROVIDER_CONFIG } from "@src/provider/providers/config.provider";
import { fromLegacyProviderStats, type ProviderGraphData, toProviderGraphData } from "@src/provider/services/provider-graph-data/provider-graph-data.mapper";
import { ProviderInventoryDelegationService } from "@src/provider/services/provider-inventory-delegation/provider-inventory-delegation.service";
import { ProviderInventoryGraphDataService } from "@src/provider/services/provider-inventory-graph-data/provider-inventory-graph-data.service";
import { type ProviderStats, type ProviderStatsKey } from "@src/types";

export { emptyProviderGraphData } from "@src/provider/services/provider-graph-data/provider-graph-data.mapper";

@singleton()
export class ProviderGraphDataService {
  readonly #providerConfig: ProviderConfig;
  readonly #chainDb: Sequelize;
  readonly #providerInventoryGraphDataService: ProviderInventoryGraphDataService;
  readonly #providerInventoryDelegationService: ProviderInventoryDelegationService;

  constructor(
    @inject(CHAIN_DB) chainDb: Sequelize,
    @inject(PROVIDER_CONFIG) providerConfig: ProviderConfig,
    providerInventoryGraphDataService: ProviderInventoryGraphDataService,
    providerInventoryDelegationService: ProviderInventoryDelegationService
  ) {
    this.#chainDb = chainDb;
    this.#providerConfig = providerConfig;
    this.#providerInventoryGraphDataService = providerInventoryGraphDataService;
    this.#providerInventoryDelegationService = providerInventoryDelegationService;
  }

  async getProviderGraphData(dataName: ProviderStatsKey): Promise<ProviderGraphData> {
    return await this.#providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA,
      route: `/v1/provider-graph-data/${dataName}`,
      fromProviderInventory: () => this.#providerInventoryGraphDataService.getProviderGraphData(dataName),
      fromLegacy: () => this.getLegacyProviderGraphData(dataName)
    });
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  private async getLegacyProviderGraphData(dataName: ProviderStatsKey): Promise<ProviderGraphData> {
    const result = await this.#findLegacyProviderStats();

    return toProviderGraphData(result.map(fromLegacyProviderStats), dataName);
  }

  async #findLegacyProviderStats(): Promise<ProviderStats[]> {
    return this.#chainDb.query<ProviderStats>(
      `SELECT d."date", (SUM("activeCPU") + SUM("pendingCPU") + SUM("availableCPU")) AS "cpu", (SUM("activeGPU") + SUM("pendingGPU") + SUM("availableGPU")) AS "gpu", (SUM("activeMemory") + SUM("pendingMemory") + SUM("availableMemory")) AS memory, (SUM("activeStorage") + SUM("pendingStorage") + SUM("availableStorage")) as storage, COUNT(*) as count
          FROM "day" d
          INNER JOIN (
          SELECT DISTINCT ON("hostUri",DATE("checkDate"))
            DATE("checkDate") AS date,
            ps."activeCPU", ps."pendingCPU", ps."availableCPU",
            ps."activeGPU", ps."pendingGPU", ps."availableGPU",
            ps."activeMemory", ps."pendingMemory", ps."availableMemory",
            ps."activeEphemeralStorage" + COALESCE(ps."activePersistentStorage", 0) AS "activeStorage", ps."pendingEphemeralStorage" + COALESCE(ps."pendingPersistentStorage", 0) AS "pendingStorage", ps."availableEphemeralStorage" + COALESCE(ps."availablePersistentStorage", 0) AS "availableStorage",
            ps."isOnline"
          FROM "providerSnapshot" ps
          INNER JOIN "day" d ON d."date" = DATE(ps."checkDate")
          INNER JOIN "block" b ON b.height=d."lastBlockHeightYet"
          INNER JOIN "provider" ON "provider"."owner"=ps."owner"
          WHERE ps."isLastSuccessOfDay" = TRUE AND ps."checkDate" >= b."datetime" - (:grace_duration * INTERVAL '1 minutes')
          ORDER BY "hostUri",DATE("checkDate"),"checkDate" DESC
        ) "dailyProviderStats"
        ON DATE(d."date")="dailyProviderStats"."date"
        GROUP BY d."date"
        ORDER BY d."date" ASC`,
      {
        type: QueryTypes.SELECT,
        replacements: {
          grace_duration: this.#providerConfig.PROVIDER_UPTIME_GRACE_PERIOD_MINUTES
        }
      }
    );
  }
}
