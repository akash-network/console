import { addSeconds, subHours } from "date-fns";
import { inject, singleton } from "tsyringe";

import { JOB_NAME, type JobHandler, type JobPermissions, JobQueueService } from "@src/core";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import type { FailoverReason } from "@src/failover/model-schemas";
import { DeploymentFailoverRepository } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import { AdvanceFailover, advanceFailoverKeyFor } from "@src/failover/services/advance-failover/advance-failover.job";
import { FailoverStarterService } from "@src/failover/services/failover-starter/failover-starter.service";
import { FailoverWatchlistService, type WatchedLease } from "@src/failover/services/failover-watchlist/failover-watchlist.service";
import { type OfflineLeases, OfflineProviderLeasesService } from "@src/failover/services/offline-provider-leases/offline-provider-leases.service";
import { UpdateFailoverDns, updateFailoverDnsOptionsFor } from "@src/failover/services/update-failover-dns/update-failover-dns.job";
import { WATCH_FAILOVERS_KEY, WatchFailovers } from "./watch-failovers.job";

const WATCH_INTERVAL_SECONDS = 60;
const DNS_UPDATES_RESUMED_FOR_HOURS = 24;

@singleton()
export class WatchFailoversHandler implements JobHandler<WatchFailovers> {
  public readonly accepts = WatchFailovers;

  /** One queued and one running watch, so the run's own rescheduling and every replica's boot seed keep a single chain going. */
  public readonly policy = "stately";

  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly jobQueueService: JobQueueService,
    private readonly failoverWatchlistService: FailoverWatchlistService,
    private readonly offlineProviderLeasesService: OfflineProviderLeasesService,
    private readonly failoverStarterService: FailoverStarterService,
    private readonly failoverRepository: DeploymentFailoverRepository,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: WatchFailoversHandler.name });
  }

  requiresPermission(): JobPermissions {
    return [];
  }

  /** Every replica seeds on boot whatever the flag, so turning the flag on later finds the chain running. */
  async seedNextRun(): Promise<void> {
    try {
      await this.jobQueueService.enqueue(new WatchFailovers(), { singletonKey: WATCH_FAILOVERS_KEY });
    } catch (error) {
      this.#logger.error({ event: "FAILOVER_WATCH_SCHEDULE_FAILED", error });
    }
  }

  async handle(): Promise<void> {
    await this.jobQueueService.enqueue(new WatchFailovers(), {
      singletonKey: WATCH_FAILOVERS_KEY,
      startAfter: addSeconds(new Date(), WATCH_INTERVAL_SECONDS).toISOString()
    });

    await this.#resumeStalledMoves();
    await this.#resumeStalledDnsUpdates();

    const watched = await this.failoverWatchlistService.findLeases();
    await this.#move(
      watched.filter(({ isClosed }) => isClosed),
      "lease_lost"
    );
    const { movable, storingData } = await this.#findOnOfflineProviders(watched);
    await this.#move(movable, "provider_offline");

    for (const { subject, lease } of storingData) {
      await this.#attempt(lease, async () => await this.failoverStarterService.recordUnmoved(subject, lease, "provider_offline", "stores_data"));
    }
  }

  async #move(leases: WatchedLease[], reason: FailoverReason): Promise<void> {
    for (const { subject, lease } of leases) {
      await this.#attempt(lease, async () => await this.failoverStarterService.start(subject, lease, reason));
    }
  }

  /** Not knowing which providers are offline must not hold up the moves of lost leases, so the next run asks again. */
  async #findOnOfflineProviders(watched: WatchedLease[]): Promise<OfflineLeases> {
    try {
      return await this.offlineProviderLeasesService.find(watched);
    } catch (error) {
      this.#logger.error({ event: "FAILOVER_OFFLINE_PROVIDERS_UNKNOWN", error });
      return { movable: [], storingData: [] };
    }
  }

  /** A move whose job ran out of retries has no job left, and would otherwise leave its deployment without a provider. */
  async #resumeStalledMoves(): Promise<void> {
    const moving = await this.failoverRepository.findAllMoving();
    if (!moving.length) return;

    const pendingKeys = await this.jobQueueService.findPendingSingletonKeys(AdvanceFailover[JOB_NAME]);

    for (const failover of moving) {
      if (pendingKeys.has(advanceFailoverKeyFor(failover))) continue;

      await this.#attempt(failover, async () => await this.failoverStarterService.enqueueStep(failover));
    }
  }

  /** The email about a move is sent once its domains are settled, so a dead DNS job would leave the owner unaware of the move as well. */
  async #resumeStalledDnsUpdates(): Promise<void> {
    const moved = await this.failoverRepository.findMovedWithPendingDns(subHours(new Date(), DNS_UPDATES_RESUMED_FOR_HOURS));
    if (!moved.length) return;

    const pendingKeys = await this.jobQueueService.findPendingSingletonKeys(UpdateFailoverDns[JOB_NAME]);

    for (const failover of moved) {
      const { id: failoverId, walletId, organizationId, userId, dseq } = failover;
      const options = updateFailoverDnsOptionsFor(failoverId);
      if (!userId || pendingKeys.has(options.singletonKey)) continue;

      await this.#attempt(failover, async () => {
        await this.jobQueueService.enqueue(new UpdateFailoverDns({ failoverId, walletId, organizationId, userId, dseq }), options);
      });
    }
  }

  /** One deployment's failure must not keep the others from moving. */
  async #attempt({ owner, dseq }: { owner: string; dseq: string }, move: () => Promise<unknown>): Promise<void> {
    try {
      await move();
    } catch (error) {
      this.#logger.error({ event: "FAILOVER_START_FAILED", owner, dseq, error });
    }
  }
}
