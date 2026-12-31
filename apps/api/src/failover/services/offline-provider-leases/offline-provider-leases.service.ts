import { subHours, subMinutes } from "date-fns";
import { groupBy } from "lodash";
import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { BidScreeningHttpService } from "@src/deployment/services/bid-screening-http/bid-screening-http.service";
import { type ProviderOutage, ProviderOutagesHttpService } from "@src/deployment/services/provider-outages-http/provider-outages-http.service";
import { SdlService } from "@src/deployment/services/sdl/sdl.service";
import { hasCustomerStorage } from "@src/failover/lib/customer-storage/customer-storage";
import type { WatchedLease } from "@src/failover/services/failover-watchlist/failover-watchlist.service";
import { ProviderService } from "@src/provider/services/provider/provider.service";

/** `storingData`: apps whose data would be left behind, which only their owner may decide to move. */
export type OfflineLeases = { movable: WatchedLease[]; storingData: WatchedLease[] };

const OFFLINE_FOR_HOURS = 1;
const MASS_OUTAGE_MINUTES = 10;
/** Without it, providers that once died together and never came back would pause failover for good. */
const MASS_OUTAGE_PAUSES_FOR_HOURS = 6;
/** More providers than this going offline together points at our own monitoring or network rather than at them. */
const MAX_JOINT_OUTAGES = 5;

/** Finds the watched leases whose provider went offline. */
@singleton()
export class OfflineProviderLeasesService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly providerOutagesHttpService: ProviderOutagesHttpService,
    private readonly providerService: ProviderService,
    private readonly deploymentSettingRepository: DeploymentSettingRepository,
    private readonly sdlService: SdlService,
    private readonly bidScreeningHttpService: BidScreeningHttpService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: OfflineProviderLeasesService.name });
  }

  async find(watched: WatchedLease[]): Promise<OfflineLeases> {
    const found: OfflineLeases = { movable: [], storingData: [] };
    const running = watched.filter(({ isClosed }) => !isClosed);
    if (!running.length) return found;

    const outages = await this.providerOutagesHttpService.findOutagesOlderThanDays(0);
    if (isMassOutage(outages)) {
      this.#logger.error({ event: "FAILOVER_PAUSED_BY_MASS_OUTAGE", offlineProviderCount: outages.length });
      return found;
    }

    const offlineSince = subHours(new Date(), OFFLINE_FOR_HOURS);
    const offline = new Set(outages.filter(({ startedAt }) => new Date(startedAt) <= offlineSince).map(({ provider }) => provider));
    const affected = groupBy(
      running.filter(({ lease }) => offline.has(lease.provider)),
      ({ lease }) => lease.provider
    );

    for (const [provider, leases] of Object.entries(affected)) {
      if (!(await this.providerService.isUnreachable(provider))) continue;

      for (const lease of leases) {
        const group = await this.#groupOf(lease);
        if (group) found[group].push(lease);
      }
    }

    return found;
  }

  /** The app may still be running where Console can't see it, so its lease is only given up when that loses no data and another provider could take over. */
  async #groupOf({ subject, lease }: WatchedLease): Promise<keyof OfflineLeases | undefined> {
    const { owner, dseq, gseq, provider } = lease;

    try {
      const setting = await this.deploymentSettingRepository.findOneOfWallet({ userId: null, organizationId: subject.organizationId }, dseq);
      if (!setting?.sdl) return undefined;
      if (hasCustomerStorage(setting.sdl)) return "storingData";

      return (await this.hasOtherHost(setting.sdl, { gseq, provider })) ? "movable" : undefined;
    } catch (error) {
      this.#logger.error({ event: "FAILOVER_OFFLINE_CHECK_FAILED", owner, dseq, provider, error });
      return undefined;
    }
  }

  /** Whether any provider but the current one could run this placement right now. */
  async hasOtherHost(sdl: string, { gseq, provider }: { gseq: number; provider: string }): Promise<boolean> {
    const manifest = await this.sdlService.generateManifest(sdl);
    const groupSpec = manifest.ok ? manifest.value.groupSpecs[gseq - 1] : undefined;
    if (!groupSpec) return false;

    const hosts = await this.bidScreeningHttpService.findScreenedProviders(groupSpec);

    return hosts.some(host => host !== provider);
  }
}

/** Measured from each outage's start, because any stretch holding too many starts with one of them. */
function isMassOutage(outages: ProviderOutage[]): boolean {
  const recentSince = subHours(new Date(), MASS_OUTAGE_PAUSES_FOR_HOURS);
  const starts = outages.map(({ startedAt }) => new Date(startedAt)).filter(start => start > recentSince);

  return starts.some(start => starts.filter(other => other <= start && other >= subMinutes(start, MASS_OUTAGE_MINUTES)).length > MAX_JOINT_OUTAGES);
}
