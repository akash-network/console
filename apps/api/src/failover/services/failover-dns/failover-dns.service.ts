import { LIVE_LEASE_STATES } from "@akashnetwork/http-sdk";
import { addMinutes } from "date-fns";
import { inject, singleton } from "tsyringe";

import { CloudflareDnsService } from "@src/cloudflare/services/cloudflare-dns/cloudflare-dns.service";
import { TxService } from "@src/core";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { UNKNOWN_DB_PLACEHOLDER } from "@src/deployment/services/fallback-deployment-reader/fallback-deployment-reader.service";
import { SdlService } from "@src/deployment/services/sdl/sdl.service";
import { customDomainsOf, isHostname } from "@src/failover/lib/custom-domains/custom-domains";
import { ingressLabelOf, type LeaseHostedOn } from "@src/failover/lib/ingress-label/ingress-label";
import type { DnsChange } from "@src/failover/model-schemas";
import { type DeploymentFailoverOutput, DeploymentFailoverRepository } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import { FailoverNotifierService } from "@src/failover/services/failover-notifier/failover-notifier.service";
import { ProviderService } from "@src/provider/services/provider/provider.service";

const NEXT_TRY_SECONDS = 30;
/** Long enough for the app's image to be pulled and started on the new provider. */
const GIVE_UP_AFTER_MINUTES = 60;

type MovedFailover = DeploymentFailoverOutput & { toProvider: string; toOseq: number; finishedAt: Date };
type Attempt = { failover: MovedFailover; earlierLeases: LeaseHostedOn[]; userId: string; isLastTry: boolean };

/** Points a moved deployment's own domains at its new provider once the app runs there, then tells its owner about the move. */
@singleton()
export class FailoverDnsService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly failoverRepository: DeploymentFailoverRepository,
    private readonly deploymentSettingRepository: DeploymentSettingRepository,
    private readonly deploymentReaderService: DeploymentReaderService,
    private readonly sdlService: SdlService,
    private readonly providerService: ProviderService,
    private readonly cloudflareDnsService: CloudflareDnsService,
    private readonly featureFlagsService: FeatureFlagsService,
    private readonly failoverNotifier: FailoverNotifierService,
    private readonly txService: TxService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: FailoverDnsService.name });
  }

  /** Seconds until the next try, undefined once every domain is settled. */
  async advance({ failoverId, userId }: { failoverId: string; userId: string }): Promise<number | undefined> {
    const history = await this.failoverRepository.findPlacementHistoryOf(failoverId);
    const failover = history.find(({ id }) => id === failoverId);
    if (!failover || !isMoved(failover) || failover.dnsChanges?.every(isSettled)) return undefined;

    const later = history.slice(0, history.indexOf(failover));
    if (later.some(({ status }) => status === "moving")) return NEXT_TRY_SECONDS;

    const isLastTry = new Date() >= addMinutes(failover.finishedAt, GIVE_UP_AFTER_MINUTES);
    const known = failover.dnsChanges ?? (await this.#findDomains(failover));
    if (later.some(({ status }) => status === "moved")) return await this.#abandon(failover, known);

    const leaseState = await this.#readLeaseState(failover);
    if (leaseState === "closed") return await this.#abandon(failover, known);
    if (leaseState === "unknown" && !isLastTry) return NEXT_TRY_SECONDS;

    const hostByService = leaseState === "live" && !known.every(isSettled) ? await this.#findNewHosts(failover) : new Map<string, string>();
    const changes = await this.#repointAll({ failover, changes: known, hostByService, earlierLeases: earlierLeasesOf(history), userId, isLastTry });
    if (!changes.every(isSettled)) {
      await this.failoverRepository.saveDnsChanges(failover.id, changes);
      return NEXT_TRY_SECONDS;
    }

    await this.txService.transaction(async () => {
      await this.failoverRepository.saveDnsChanges(failover.id, changes);
      await this.failoverNotifier.notify(failover, "moved", changes);
    });
  }

  /** The provider's word that the app runs is worth nothing without a lease: it could keep a customer's domain after losing the app. */
  async #readLeaseState({ owner, dseq, gseq, toOseq, toProvider }: MovedFailover): Promise<"live" | "closed" | "unknown"> {
    try {
      const found = await this.deploymentReaderService.findListedByOwnerAndDseq(owner, dseq);
      if (found?.deployment.deployment.hash === UNKNOWN_DB_PLACEHOLDER) return "unknown";

      const lease = found?.leases.find(({ id }) => id.gseq === gseq && id.oseq === toOseq && id.provider === toProvider);

      return LIVE_LEASE_STATES.some(live => live === lease?.state) ? "live" : "closed";
    } catch (error) {
      this.#logger.warn({ event: "FAILOVER_NEW_LEASE_UNKNOWN", dseq, provider: toProvider, error });

      return "unknown";
    }
  }

  /** The owner isn't told the app moved, because it no longer runs there; losing that lease starts a move of its own. */
  async #abandon(failover: MovedFailover, changes: DnsChange[]): Promise<undefined> {
    this.#logger.warn({ event: "FAILOVER_DNS_ABANDONED", failoverId: failover.id, dseq: failover.dseq, provider: failover.toProvider });
    await this.failoverRepository.saveDnsChanges(
      failover.id,
      changes.map(change => (isSettled(change) ? change : { ...change, state: "manual", reason: "lease_closed" }))
    );
  }

  async #findDomains(failover: MovedFailover): Promise<DnsChange[]> {
    const setting = await this.deploymentSettingRepository.findOneOfWallet({ userId: null, organizationId: failover.organizationId }, failover.dseq);
    if (!setting?.sdl) return [];

    const movedServices = await this.#findServicesOf(setting.sdl, failover.gseq);

    return customDomainsOf(setting.sdl)
      .filter(({ service }) => !movedServices || movedServices.includes(service))
      .map(({ domain, service }) => ({ domain, service, toHost: null, state: "pending" }));
  }

  /** Read from the definition, since a provider lists only the services it has started so far and could name ones it doesn't run. */
  async #findServicesOf(sdl: string, gseq: number): Promise<string[] | undefined> {
    const manifest = await this.sdlService.generateManifest(sdl);

    return manifest.ok ? manifest.value.groups[gseq - 1]?.services.map(({ name }) => name) : undefined;
  }

  async #repointAll({ changes, hostByService, ...attempt }: Attempt & { changes: DnsChange[]; hostByService: Map<string, string> }): Promise<DnsChange[]> {
    const next: DnsChange[] = [];

    for (const change of changes) {
      next.push(isSettled(change) ? change : await this.#repoint(attempt, { ...change, toHost: hostByService.get(change.service) ?? null }));
    }

    return next;
  }

  async #repoint({ failover, earlierLeases, userId, isLastTry }: Attempt, change: DnsChange): Promise<DnsChange> {
    const { domain, service, toHost } = change;
    if (!toHost) return isLastTry ? { ...change, state: "manual", reason: "host_unknown" } : change;
    if (!this.featureFlagsService.isEnabledForSubject(FeatureFlags.DEPLOYMENT_FAILOVER, userId)) return { ...change, state: "manual", reason: "turned_off" };

    try {
      const result = await this.cloudflareDnsService.repoint(failover.organizationId, {
        domain,
        toHost,
        fromLabels: earlierLeases.map(lease => ingressLabelOf(lease, service))
      });

      return result === "updated" ? { ...change, state: "updated" } : { ...change, state: "manual", reason: result };
    } catch (error) {
      this.#logger.warn({ event: "FAILOVER_DNS_UPDATE_FAILED", failoverId: failover.id, domain, isLastTry, error });

      return isLastTry ? { ...change, state: "manual", reason: "cloudflare_failed" } : change;
    }
  }

  /** The host of each service that is up on the new lease; only a host derived from the lease counts. */
  async #findNewHosts({ owner, dseq, gseq, toOseq: oseq, toProvider: provider, walletId }: MovedFailover): Promise<Map<string, string>> {
    try {
      const auth = await this.providerService.toProviderAuth({ walletId, provider }, ["status"]);
      const status = await this.providerService.getLeaseStatus(provider, dseq, gseq, oseq, auth);

      return new Map(
        Object.entries(status.services ?? {}).flatMap(([name, service]) => {
          const label = ingressLabelOf({ owner, dseq, gseq, oseq, provider }, name);
          const host = service.available ? service.uris?.map(uri => uri.toLowerCase()).find(uri => isHostWithLabel(uri, label)) : undefined;

          return host ? [[name, host] as const] : [];
        })
      );
    } catch (error) {
      this.#logger.warn({ event: "FAILOVER_NEW_HOSTS_UNKNOWN", dseq, provider, error });

      return new Map();
    }
  }
}

function isMoved(failover: DeploymentFailoverOutput): failover is MovedFailover {
  return failover.status === "moved" && !!failover.toProvider && !!failover.toOseq && !!failover.finishedAt;
}

function isSettled({ state }: DnsChange): boolean {
  return state !== "pending";
}

function isHostWithLabel(host: string, label: string): boolean {
  return host.startsWith(`${label}.`) && isHostname(host);
}

/** Every lease a move of this placement started from, so a domain an earlier move left behind still catches up. */
function earlierLeasesOf(history: DeploymentFailoverOutput[]): LeaseHostedOn[] {
  return history.map(({ owner, dseq, gseq, fromOseq: oseq, fromProvider: provider }) => ({ owner, dseq, gseq, oseq, provider }));
}
