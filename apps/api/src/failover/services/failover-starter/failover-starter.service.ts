import { subHours } from "date-fns";
import { inject, singleton } from "tsyringe";

import { JobQueueService, TxService } from "@src/core";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import type { FailoverOutcome, FailoverPrice, FailoverReason } from "@src/failover/model-schemas";
import {
  type DeploymentFailoverOutput,
  DeploymentFailoverRepository,
  type EarlierMove
} from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import { ADVANCE_FAILOVER_RETRY_OPTIONS, AdvanceFailover, advanceFailoverKeyFor } from "@src/failover/services/advance-failover/advance-failover.job";
import { FailoverNotifierService } from "@src/failover/services/failover-notifier/failover-notifier.service";

const MAX_MOVES_PER_DAY = 3;
const LEFT_PROVIDERS_EXCLUDED_FOR_HOURS = 24;

/** Whose deployment moves: the wallet that owns it, and the organization and member it is filed under. */
export type FailoverSubject = { walletId: number; organizationId: string; userId: string };

export type LostLease = { owner: string; dseq: string; gseq: number; oseq: number; provider: string; price: FailoverPrice };

type UnmovedOutcome = Extract<FailoverOutcome, "too_many_moves" | "stores_data">;

@singleton()
export class FailoverStarterService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly failoverRepository: DeploymentFailoverRepository,
    private readonly jobQueueService: JobQueueService,
    private readonly txService: TxService,
    private readonly failoverNotifier: FailoverNotifierService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: FailoverStarterService.name });
  }

  /** The move and its first step are written together, so neither exists without the other. */
  async start(subject: FailoverSubject, lease: LostLease, reason: FailoverReason): Promise<DeploymentFailoverOutput | undefined> {
    if (reason !== "requested" && (await this.#hasMovedTooOften(lease))) return await this.recordUnmoved(subject, lease, reason, "too_many_moves");

    const earlierMoves = await this.failoverRepository.findEarlierMovesOf(lease);

    return await this.txService.transaction(async () => {
      const failover = await this.failoverRepository.start({
        ...newFailoverOf(subject, lease, reason),
        fromPrice: acceptedPriceOf(lease, earlierMoves),
        excludedProviders: recentlyLeftProvidersOf(earlierMoves)
      });
      if (!failover) return undefined;

      await this.enqueueStep(failover);
      this.#logger.info({ event: "FAILOVER_STARTED", failoverId: failover.id, reason, ...lease });

      return failover;
    });
  }

  /** Kept in the history like a failed move, so the owner sees why nothing happened and the watch does not try this loss again. */
  async recordUnmoved(subject: FailoverSubject, lease: LostLease, reason: FailoverReason, outcome: UnmovedOutcome): Promise<undefined> {
    await this.txService.transaction(async () => {
      const unmoved = await this.failoverRepository.start({ ...newFailoverOf(subject, lease, reason), status: "failed", outcome, finishedAt: new Date() });
      if (unmoved) await this.failoverNotifier.notify(unmoved, outcome);
    });
    this.#logger.warn({ event: "FAILOVER_NOT_STARTED", reason, outcome, ...lease });
  }

  /** Without the member it was filed under no provider can be sent the app, so the move ends rather than holding its placement forever. */
  async enqueueStep({ id, walletId, organizationId, userId, owner, dseq, gseq }: DeploymentFailoverOutput): Promise<void> {
    if (!userId) {
      await this.failoverRepository.finish(id, { status: "cancelled", outcome: "turned_off" });
      this.#logger.warn({ event: "FAILOVER_WITHOUT_FILER", failoverId: id, owner, dseq });
      return;
    }

    await this.jobQueueService.enqueue(new AdvanceFailover({ failoverId: id, walletId, organizationId, userId, owner, dseq, gseq }), {
      singletonKey: advanceFailoverKeyFor({ owner, dseq, gseq }),
      ...ADVANCE_FAILOVER_RETRY_OPTIONS
    });
  }

  async #hasMovedTooOften(deployment: LostLease): Promise<boolean> {
    return (await this.failoverRepository.countMovedSince(deployment, subHours(new Date(), 24))) >= MAX_MOVES_PER_DAY;
  }
}

/** What the owner agreed to before the first move, so the price limit can't creep up from one move to the next. */
function acceptedPriceOf({ price }: LostLease, [first]: EarlierMove[]): FailoverPrice {
  return first?.fromPrice.denom === price.denom ? first.fromPrice : price;
}

/** A move doesn't say when it ruled a provider out, so that counts from its end, except for those it took over from earlier moves. */
function recentlyLeftProvidersOf(earlierMoves: EarlierMove[]): string[] {
  const leftAt = new Map<string, Date>();
  const isExcludedAt = (provider: string, time: Date) => (leftAt.get(provider) ?? 0) > subHours(time, LEFT_PROVIDERS_EXCLUDED_FOR_HOURS);

  for (const { fromProvider, excludedProviders, createdAt, finishedAt } of earlierMoves) {
    for (const provider of excludedProviders) {
      if (!isExcludedAt(provider, createdAt)) leftAt.set(provider, finishedAt ?? createdAt);
    }
    leftAt.set(fromProvider, createdAt);
  }

  return [...leftAt.keys()].filter(provider => isExcludedAt(provider, new Date()));
}

function newFailoverOf(subject: FailoverSubject, { owner, dseq, gseq, oseq, provider, price }: LostLease, reason: FailoverReason) {
  return { ...subject, owner, dseq, gseq, reason, fromProvider: provider, fromOseq: oseq, fromPrice: price };
}
