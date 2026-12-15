import { addSeconds } from "date-fns";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { ActivityService } from "@src/activity/services/activity/activity.service";
import type { WalletInitialized } from "@src/billing/repositories";
import { ManagedSignerService, RpcMessageService } from "@src/billing/services";
import { type CreateLogger, JOB_NAME, JobQueueService, LOGGER_FACTORY, TxService } from "@src/core";
import { AutoDeployAnalyticsService } from "@src/deployment/services/auto-deploy-analytics/auto-deploy-analytics.service";
import { AUTO_LEASE_RETRY_OPTIONS, AutoLease, autoLeaseKeyFor } from "@src/deployment/services/auto-lease/auto-lease.job";
import { leaseWalletRefOf } from "@src/deployment/services/create-lease/create-lease.job";
import { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { UNKNOWN_DB_PLACEHOLDER } from "@src/deployment/services/fallback-deployment-reader/fallback-deployment-reader.service";
import type { QueuedLeaseSigner } from "@src/deployment/services/lease/lease.service";
import { ReconcileLeaseCreate, reconcileLeaseCreateKeyFor } from "@src/deployment/services/reconcile-lease-create/reconcile-lease-create.job";
import { matchingLeaseActivityOf } from "@src/deployment/utils/lease-activity/lease-activity";

/** The match leaves a deployment alone while a lease job still holds it, so it starts once the job that asked for it has finished. */
const MATCH_DELAY_SECONDS = 15;

export type LeaseRematch = { activityId: string; dseq: string; excludedProviders: string[] };

/** Puts a one-click deploy whose provider closed the lease before taking the manifest back up for bids, so Console's match picks another provider for the same deployment and deposit. */
@singleton()
export class LeaseRematchService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly deploymentReaderService: DeploymentReaderService,
    private readonly signerService: ManagedSignerService,
    private readonly rpcMessageService: RpcMessageService,
    private readonly activityService: ActivityService,
    private readonly jobQueueService: JobQueueService,
    private readonly txService: TxService,
    private readonly autoDeployAnalyticsService: AutoDeployAnalyticsService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: LeaseRematchService.name });
  }

  /** The check queued for the closed lease is called off, since it would otherwise record that lease as never created while the match runs. */
  async rematch({ wallet, userId, assertMayStillSign }: QueuedLeaseSigner, { activityId, dseq, excludedProviders }: LeaseRematch): Promise<void> {
    await assertMayStillSign();
    await this.#resumePausedGroups(wallet, dseq, userId);

    const now = new Date();
    await this.txService.transaction(async () => {
      await this.jobQueueService.cancelCreatedBy({ name: ReconcileLeaseCreate[JOB_NAME], singletonKey: reconcileLeaseCreateKeyFor(activityId) });
      await this.activityService.settle(activityId, matchingLeaseActivityOf({ userId, dseq }));
      await this.jobQueueService.enqueue(
        new AutoLease({ userId, ...leaseWalletRefOf(wallet), owner: wallet.address, dseq, activityId, startedAt: now.toISOString(), excludedProviders }),
        { singletonKey: autoLeaseKeyFor({ owner: wallet.address, dseq }), startAfter: addSeconds(now, MATCH_DELAY_SECONDS), ...AUTO_LEASE_RETRY_OPTIONS }
      );
    });

    this.#logger.info({ event: "LEASE_REMATCH_STARTED", activityId, dseq, excludedProviders });
    this.autoDeployAnalyticsService.trackRematched({ userId, dseq, excludedProviders });
  }

  /** A group an earlier attempt already resumed is open again, so a retry resumes only what is still paused; the database fallback reports every group open, so its answer is never trusted. */
  async #resumePausedGroups(wallet: WalletInitialized, dseq: string, userId: string): Promise<void> {
    const listed = await this.deploymentReaderService.findListedByOwnerAndDseq(wallet.address, dseq);
    if (listed?.deployment.deployment.hash === UNKNOWN_DB_PLACEHOLDER) throw createError(503, "The blockchain did not answer which groups are paused");

    const paused = listed?.deployment.groups.filter(group => group.state === "paused") ?? [];
    if (!paused.length) return;

    const messages = paused.map(({ id }) => this.rpcMessageService.getStartGroupMsg({ owner: wallet.address, dseq, gseq: id.gseq }));
    await this.signerService.executeDecodedTxByUserWallet(wallet, messages, { actingUserId: userId });
  }
}
