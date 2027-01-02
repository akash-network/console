import { type Bid, LIVE_LEASE_STATES, type RpcLease } from "@akashnetwork/http-sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { addHours, addMinutes, differenceInSeconds } from "date-fns";
import { inject, singleton } from "tsyringe";

import type { WalletInitialized } from "@src/billing/repositories";
import { ManagedSignerService, RpcMessageService } from "@src/billing/services";
import { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import { JobQueueService, TxService } from "@src/core";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { DeploymentWriterService } from "@src/deployment/services/deployment-writer/deployment-writer.service";
import { isLeaseClosedBeforeManifest, LeaseService } from "@src/deployment/services/lease/lease.service";
import { SystemCloseActivityService } from "@src/deployment/services/system-close-activity/system-close-activity.service";
import type { FailoverOutcome, FailoverStatus } from "@src/failover/model-schemas";
import { type DeploymentFailoverOutput, DeploymentFailoverRepository } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import { FailoverNotifierService } from "@src/failover/services/failover-notifier/failover-notifier.service";
import { FailoverProviderPickerService } from "@src/failover/services/failover-provider-picker/failover-provider-picker.service";
import { UpdateFailoverDns, updateFailoverDnsOptionsFor } from "@src/failover/services/update-failover-dns/update-failover-dns.job";
import { isManifestInvalid, ProviderService } from "@src/provider/services/provider/provider.service";

/** Providers bid within a block or two, so by now the nearest of them has had its chance. */
export const BID_COLLECTION_SECONDS = 45;
const NEXT_LOOK_SECONDS = 15;
/** Providers withdraw a bid about 5 min 20 s after making it unless they are set up otherwise, so a later choice may be refused. */
const BID_LIFETIME_SECONDS = 5 * 60;
const FIRST_REOPEN_AFTER_SECONDS = 15 * 60;
const LATER_REOPEN_AFTER_SECONDS = 60 * 60;
const GIVE_UP_AFTER_HOURS = 24;
/** Providers close a lease themselves when no manifest reached them within 5 minutes. */
const MANIFEST_DEADLINE_MINUTES = 4;
/** A lease transaction whose answer was lost can still land this long after, so no other bid is taken until then. */
const CHOICE_KEPT_MINUTES = 2;

type Lease = RpcLease["lease"];
type Move = { failover: DeploymentFailoverOutput; wallet: WalletInitialized; userId: string };
type Placement = { groupState: string; liveLease: Lease | undefined; hasOtherLiveLeases: boolean };

/** Moves one placement one step per call, reading the chain each time, so a step repeated after a crash carries on from what really happened. */
@singleton()
export class FailoverMoveService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly failoverRepository: DeploymentFailoverRepository,
    private readonly deploymentSettingRepository: DeploymentSettingRepository,
    private readonly walletReaderService: WalletReaderService,
    private readonly deploymentReaderService: DeploymentReaderService,
    private readonly deploymentWriterService: DeploymentWriterService,
    private readonly leaseService: LeaseService,
    private readonly providerPicker: FailoverProviderPickerService,
    private readonly providerService: ProviderService,
    private readonly signerService: ManagedSignerService,
    private readonly rpcMessageService: RpcMessageService,
    private readonly systemCloseActivityService: SystemCloseActivityService,
    private readonly featureFlagsService: FeatureFlagsService,
    private readonly jobQueueService: JobQueueService,
    private readonly txService: TxService,
    private readonly failoverNotifier: FailoverNotifierService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: FailoverMoveService.name });
  }

  /** Seconds until the move needs another step, undefined once it is over. */
  async advance({ failoverId, userId }: { failoverId: string; userId: string }): Promise<number | undefined> {
    const failover = await this.failoverRepository.findMoving(failoverId);
    if (!failover) return undefined;

    const move: Move = { failover, userId, wallet: await this.walletReaderService.getWalletById(failover.walletId) };
    if (!(await this.#isStillWanted(move))) return await this.#stop(move);

    const placement = await this.#readPlacement(move);
    if (!placement) return await this.#finishClosed(move, "deployment_closed");
    if (placement.liveLease) return await this.#advanceLeased(move, placement.liveLease);
    if (new Date() >= addHours(failover.createdAt, GIVE_UP_AFTER_HOURS)) return await this.#giveUp(move, placement);
    if (placement.groupState === "paused") return await this.#reopenPaused(move);

    return await this.#leaseNewProvider(move);
  }

  /** Read on every step, so turning failover or its flag off stops a move under way. */
  async #isStillWanted({ failover, wallet, userId }: Move): Promise<boolean> {
    if (wallet.abuseLockedAt || wallet.reservationId || wallet.isTrialing) return false;

    const setting = await this.deploymentSettingRepository.findOneOfWallet(wallet, failover.dseq);
    if (!setting?.sdl || setting.closed || !(setting.failoverEnabled || failover.reason === "requested")) return false;

    return this.featureFlagsService.isEnabledForSubject(FeatureFlags.DEPLOYMENT_FAILOVER, userId);
  }

  async #readPlacement({ failover }: Move): Promise<Placement | undefined> {
    const found = await this.deploymentReaderService.findConfirmedOnChain(failover.owner, failover.dseq);
    if (found?.deployment.deployment.state !== "active") return undefined;

    const group = found.deployment.groups.find(({ id }) => id.gseq === failover.gseq);
    if (group?.state !== "open" && group?.state !== "paused") return undefined;

    const liveLeases = found.leases.filter(({ state }) => LIVE_LEASE_STATES.some(live => live === state));

    return {
      groupState: group.state,
      liveLease: liveLeases.find(({ id }) => id.gseq === failover.gseq),
      hasOtherLiveLeases: liveLeases.some(({ id }) => id.gseq !== failover.gseq)
    };
  }

  async #advanceLeased(move: Move, lease: Lease): Promise<number | undefined> {
    const { failover } = move;

    if (isLeaseWith(lease, failover.toProvider, failover.toOseq)) {
      return failover.excludedProviders.includes(lease.id.provider) ? await this.#leaveLease(move, lease) : await this.#deliverOrLeave(move, lease);
    }

    if (!isLeaseWith(lease, failover.fromProvider, failover.fromOseq)) return await this.#callOff(move, "leased_elsewhere");
    const isStillGone = failover.reason !== "lease_lost" && (await this.providerService.isUnreachable(failover.fromProvider));
    if (!isStillGone) return await this.#callOff(move, "provider_back");

    return await this.#leaveLease(move, lease);
  }

  /** Tried once more even past the deadline, so an app that already runs there isn't taken down because an earlier step couldn't record it. */
  async #deliverOrLeave(move: Move, lease: Lease): Promise<number | undefined> {
    const nextLookSeconds = await this.#deliverTo(move, lease.id);
    const { chosenAt } = move.failover;
    const isPastDeadline = !chosenAt || new Date() >= addMinutes(chosenAt, MANIFEST_DEADLINE_MINUTES);

    return nextLookSeconds !== undefined && isPastDeadline ? await this.#leaveLease(move, lease) : nextLookSeconds;
  }

  /** A provider pauses the placement by closing its lease, so one Console chose has just failed it and must not win the next bids too. */
  async #reopenPaused(move: Move): Promise<number> {
    const { toProvider } = move.failover;
    const failover = toProvider ? await this.#exclude(move.failover, toProvider) : move.failover;

    return await this.#putUpForBids({ ...move, failover }, [this.#startGroupMsg(move)]);
  }

  /** The provider is ruled out before the lease is closed, so a crash in between can't lead back to it. */
  async #leaveLease(move: Move, { id }: Lease): Promise<number> {
    const { owner, dseq, gseq, oseq, provider, bseq } = id;
    const failover = await this.#exclude(move.failover, provider);

    return await this.#putUpForBids({ ...move, failover }, [this.rpcMessageService.getCloseLeaseMsg({ owner, dseq, gseq, oseq, provider, bseq })]);
  }

  /** Closing a lease or starting a paused group opens a new order in the same transaction, which is what providers bid on. */
  async #putUpForBids({ failover, wallet, userId }: Move, messages: EncodeObject[]): Promise<number> {
    await this.signerService.executeDecodedTxByUserWallet(wallet, messages, { actingUserId: userId });
    await this.failoverRepository.saveProgress(failover.id, { bidsRequestedAt: new Date(), toProvider: null, toOseq: null, toPrice: null, chosenAt: null });
    this.#logger.info({ event: "FAILOVER_UP_FOR_BIDS", ...logFieldsOf(failover) });

    return BID_COLLECTION_SECONDS;
  }

  async #leaseNewProvider(move: Move): Promise<number | undefined> {
    const { failover, wallet } = move;

    if (!failover.bidsRequestedAt) {
      await this.failoverRepository.saveProgress(failover.id, { bidsRequestedAt: new Date() });
      return BID_COLLECTION_SECONDS;
    }

    const waitedSeconds = differenceInSeconds(new Date(), failover.bidsRequestedAt);
    if (waitedSeconds < BID_COLLECTION_SECONDS) return BID_COLLECTION_SECONDS - waitedSeconds;

    const chosen = chosenPlacementOf(failover);
    if (chosen) return await this.#deliverTo(move, chosen);

    if (waitedSeconds < BID_LIFETIME_SECONDS) {
      const bid = await this.providerPicker.pick(wallet, failover);
      return bid ? await this.#choose(move, bid) : NEXT_LOOK_SECONDS;
    }

    const reopenAfterSeconds = reopenAfterSecondsOf(failover, failover.bidsRequestedAt);
    if (waitedSeconds < reopenAfterSeconds) return reopenAfterSeconds - waitedSeconds;

    return await this.#putUpForBids(move, [this.#pauseGroupMsg(move), this.#startGroupMsg(move)]);
  }

  async #choose(move: Move, { bid: { id, price } }: Bid): Promise<number | undefined> {
    const failover = await this.failoverRepository.saveProgress(move.failover.id, {
      toProvider: id.provider,
      toOseq: id.oseq,
      toPrice: { denom: price.denom, amount: price.amount },
      chosenAt: new Date()
    });
    this.#logger.info({ event: "FAILOVER_PROVIDER_CHOSEN", ...logFieldsOf(failover), toProvider: id.provider });

    return await this.#deliverTo({ ...move, failover }, id);
  }

  /** Creates the lease unless it already exists and sends the app, so repeating it is safe; a provider that can't take the app is ruled out. */
  async #deliverTo(move: Move, { dseq, gseq, oseq, provider }: Lease["id"]): Promise<number | undefined> {
    const { wallet, userId, failover } = move;

    try {
      await this.leaseService.createQueuedLeases({ wallet, userId, assertMayStillSign: async () => {} }, [{ dseq, gseq, oseq, provider }]);
    } catch (error) {
      this.#logger.warn({ event: "FAILOVER_DELIVERY_FAILED", ...logFieldsOf(failover), toProvider: provider, error });
      if (isLeaseClosedBeforeManifest(error) || isManifestInvalid(error)) await this.#exclude(failover, provider);

      return NEXT_LOOK_SECONDS;
    }

    return await this.#finishMoved(move);
  }

  /** The DNS update is queued with the outcome, so a finished move can't be left without it. */
  async #finishMoved(move: Move): Promise<undefined> {
    const { failover, userId } = move;
    const { id: failoverId, walletId, organizationId, dseq } = failover;

    await this.txService.transaction(async () => {
      await this.#finish(move, "moved");
      await this.jobQueueService.enqueue(
        new UpdateFailoverDns({ failoverId, walletId, organizationId, userId, dseq }),
        updateFailoverDnsOptionsFor(failoverId)
      );
    });
  }

  async #exclude(failover: DeploymentFailoverOutput, provider: string): Promise<DeploymentFailoverOutput> {
    return await this.failoverRepository.saveProgress(failover.id, { excludedProviders: [...new Set([...failover.excludedProviders, provider])] });
  }

  async #finishClosed(move: Move, outcome: FailoverOutcome): Promise<undefined> {
    return move.failover.outcome === "no_provider" ? await this.#finishGivenUp(move, "no_provider") : await this.#callOff(move, outcome);
  }

  /** The outcome is written before the close, so a retry that finds the deployment closed knows Console did it and still tells the owner. */
  async #giveUp(move: Move, { hasOtherLiveLeases }: Placement): Promise<undefined> {
    const { wallet, failover } = move;

    if (hasOtherLiveLeases) return await this.#finishGivenUp(move, "still_running_elsewhere");

    await this.failoverRepository.saveProgress(failover.id, { outcome: "no_provider" });
    if (await this.deploymentWriterService.close(wallet, failover.dseq, { reason: null })) {
      await this.systemCloseActivityService.record({ wallet, dseq: failover.dseq, reason: "no_lease" });
    }

    return await this.#finishGivenUp(move, "no_provider");
  }

  async #finishGivenUp(move: Move, notice: "no_provider" | "still_running_elsewhere"): Promise<undefined> {
    await this.txService.transaction(async () => {
      const finished = await this.#finish(move, "failed", "no_provider");
      if (finished) await this.failoverNotifier.notify(finished, notice);
    });
  }

  /** Its owner hears about it only when the move already cost the deployment its provider, and a lease the app was never sent to doesn't count as one. */
  async #stop(move: Move): Promise<undefined> {
    if (move.wallet.abuseLockedAt) return await this.#callOff(move, "turned_off");

    const { toProvider, toOseq } = move.failover;
    const placement = await this.#readPlacement(move);
    if (!placement) return await this.#finishClosed(move, "turned_off");
    if (placement.liveLease && !isLeaseWith(placement.liveLease, toProvider, toOseq)) return await this.#callOff(move, "turned_off");

    await this.txService.transaction(async () => {
      const finished = await this.#finish(move, "cancelled", "turned_off");
      if (finished) await this.failoverNotifier.notify(finished, placement.hasOtherLiveLeases ? "partly_stopped" : "stopped");
    });
  }

  async #callOff(move: Move, outcome: FailoverOutcome): Promise<undefined> {
    await this.#finish(move, "cancelled", outcome);
  }

  async #finish({ failover }: Move, status: Exclude<FailoverStatus, "moving">, outcome?: FailoverOutcome): Promise<DeploymentFailoverOutput | undefined> {
    const finished = await this.failoverRepository.finish(failover.id, { status, outcome });
    if (finished) this.#logger.info({ event: "FAILOVER_FINISHED", ...logFieldsOf(finished), toProvider: finished.toProvider, status, outcome });

    return finished;
  }

  #startGroupMsg({ failover: { owner, dseq, gseq } }: Move): EncodeObject {
    return this.rpcMessageService.getStartGroupMsg({ owner, dseq, gseq });
  }

  #pauseGroupMsg({ failover: { owner, dseq, gseq } }: Move): EncodeObject {
    return this.rpcMessageService.getPauseGroupMsg({ owner, dseq, gseq });
  }
}

function isLeaseWith({ id }: Lease, provider: string | null, oseq: number | null): boolean {
  return id.provider === provider && id.oseq === oseq;
}

function chosenPlacementOf({ dseq, gseq, owner, toProvider, toOseq, chosenAt, excludedProviders }: DeploymentFailoverOutput): Lease["id"] | undefined {
  if (!toProvider || !toOseq || !chosenAt || excludedProviders.includes(toProvider)) return undefined;
  if (new Date() >= addMinutes(chosenAt, CHOICE_KEPT_MINUTES)) return undefined;

  return { owner, dseq, gseq, oseq: toOseq, provider: toProvider } as Lease["id"];
}

function reopenAfterSecondsOf({ createdAt }: DeploymentFailoverOutput, bidsRequestedAt: Date): number {
  return differenceInSeconds(bidsRequestedAt, createdAt) < FIRST_REOPEN_AFTER_SECONDS ? FIRST_REOPEN_AFTER_SECONDS : LATER_REOPEN_AFTER_SECONDS;
}

function logFieldsOf({ id, owner, dseq, gseq, reason, fromProvider }: DeploymentFailoverOutput) {
  return { failoverId: id, owner, dseq, gseq, reason, fromProvider };
}
