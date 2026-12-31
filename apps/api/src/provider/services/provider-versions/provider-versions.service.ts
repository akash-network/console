import { sub } from "date-fns";
import uniqBy from "lodash/uniqBy";
import * as semver from "semver";
import { QueryTypes, Sequelize } from "sequelize";
import { inject, singleton } from "tsyringe";

import { Memoize } from "@src/caching/helpers";
import { CHAIN_DB } from "@src/chain";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { ProviderVersionsResponse } from "@src/provider/http-schemas/provider-versions.schema";
import type { ProviderConfig } from "@src/provider/providers/config.provider";
import { PROVIDER_CONFIG } from "@src/provider/providers/config.provider";
import { ProviderInventoryDelegationService } from "@src/provider/services/provider-inventory-delegation/provider-inventory-delegation.service";
import { ProviderInventoryStateHttpService } from "@src/provider/services/provider-inventory-state-http/provider-inventory-state-http.service";
import { toUTC } from "@src/utils";
import { round } from "@src/utils/math";

const UNKNOWN_VERSION = "<UNKNOWN>";

interface ProviderHostVersion {
  hostUri: string;
  akashVersion: string | null;
}

@singleton()
export class ProviderVersionsService {
  readonly #providerConfig: ProviderConfig;
  readonly #chainDb: Sequelize;
  readonly #providerInventoryStateHttpService: ProviderInventoryStateHttpService;
  readonly #providerInventoryDelegationService: ProviderInventoryDelegationService;

  constructor(
    @inject(CHAIN_DB) chainDb: Sequelize,
    @inject(PROVIDER_CONFIG) providerConfig: ProviderConfig,
    providerInventoryStateHttpService: ProviderInventoryStateHttpService,
    providerInventoryDelegationService: ProviderInventoryDelegationService
  ) {
    this.#chainDb = chainDb;
    this.#providerConfig = providerConfig;
    this.#providerInventoryStateHttpService = providerInventoryStateHttpService;
    this.#providerInventoryDelegationService = providerInventoryDelegationService;
  }

  async getProviderVersions(): Promise<ProviderVersionsResponse> {
    return await this.#providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_PROVIDERS,
      route: "/v1/provider-versions",
      fromProviderInventory: () => this.getProviderVersionsFromInventory(),
      fromLegacy: () => this.#getLegacyProviderVersions()
    });
  }

  @Memoize({ ttlInSeconds: 60 })
  private async getProviderVersionsFromInventory(): Promise<ProviderVersionsResponse> {
    const onlineSince = this.#graceDate();
    const states = await this.#providerInventoryStateHttpService.findProviderStates();
    const recentlyOnline = states.filter(state => state.isOnline || (state.lastSeenAt !== null && new Date(state.lastSeenAt) >= onlineSince));

    return groupByVersion(uniqBy(recentlyOnline, state => state.hostUri));
  }

  async #getLegacyProviderVersions(): Promise<ProviderVersionsResponse> {
    const providers = await this.#chainDb.query<ProviderHostVersion>(
      `
    SELECT DISTINCT ON ("hostUri") "hostUri","akashVersion"
    FROM provider p
    INNER JOIN "providerSnapshot" ps ON ps.id=p."lastSuccessfulSnapshotId"
    WHERE p."isOnline" IS TRUE OR ps."checkDate" >= :grace_date
  `,
      {
        type: QueryTypes.SELECT,
        replacements: {
          grace_date: toUTC(this.#graceDate())
        }
      }
    );

    return groupByVersion(providers);
  }

  #graceDate(): Date {
    return sub(new Date(), { minutes: this.#providerConfig.PROVIDER_UPTIME_GRACE_PERIOD_MINUTES });
  }
}

function groupByVersion(providers: ProviderHostVersion[]): ProviderVersionsResponse {
  const groupedMap = new Map<string, string[]>();

  for (const provider of providers) {
    const version = provider.akashVersion ?? UNKNOWN_VERSION;
    let hostUris = groupedMap.get(version);
    if (!hostUris) {
      hostUris = [];
      groupedMap.set(version, hostUris);
    }

    hostUris.push(provider.hostUri);
  }

  const results = Array.from(groupedMap.entries()).map(([version, hostUris]) => ({
    version,
    count: hostUris.length,
    ratio: round(hostUris.length / providers.length, 2),
    providers: Array.from(new Set(hostUris))
  }));

  return results
    .filter(x => x.version !== UNKNOWN_VERSION)
    .sort((a, b) => semver.compare(b.version, a.version))
    .concat(results.filter(x => x.version === UNKNOWN_VERSION))
    .reduce((acc, x) => {
      acc[x.version] = x;
      return acc;
    }, {} as ProviderVersionsResponse);
}
