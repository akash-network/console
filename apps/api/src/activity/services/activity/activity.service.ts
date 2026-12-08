import createError, { isHttpError } from "http-errors";
import { inject, singleton } from "tsyringe";

import { decodeActivityCursor, encodeActivityCursor } from "@src/activity/lib/activity-cursor/activity-cursor";
import type { ActivityStatus, ActivityType, AlertActivityType, FiledActivity, NewActivity } from "@src/activity/model-schemas";
import {
  type ActivityFeed,
  type ActivityOutput,
  ActivityRepository,
  type ActivitySelection,
  isDedupeKeyTaken,
  isUnknownUser
} from "@src/activity/repositories/activity/activity.repository";
import { ActivityInstrumentationService } from "@src/activity/services/activity-instrumentation/activity-instrumentation.service";
import { PurgeExpiredActivities, purgeExpiredActivitiesOptionsFor } from "@src/activity/services/purge-expired-activities/purge-expired-activities.job";
import { AuthService } from "@src/auth/services/auth.service";
import { type CreateLogger, JobQueueService, LOGGER_FACTORY, TxService } from "@src/core";
import { ORGANIZATION_FORBIDDEN_ERROR_CODE } from "@src/core/repositories/org-scoped.repository";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { isProjectInScope, readableProjectIdsOf } from "@src/organization/lib/project-scope/project-scope";
import { OrganizationContextResolver } from "@src/organization/services/organization-context/organization-context.resolver";
import type { OrganizationContext } from "@src/organization/types/organization-context";
import { ACCOUNT_TERMINATED_ERROR_CODE } from "@src/user/lib/account-status/account-status";
import type { UserOutput } from "@src/user/repositories";
import { UserRepository } from "@src/user/repositories/user/user.repository";

export type ActivityPage = { activities: ActivityOutput[]; hasMore: boolean; nextCursor: string | null };

type ActivityOutcome = Pick<NewActivity, "userId" | "status" | "meta" | "dedupeKey">;

export type NewAlertActivity = Pick<NewActivity, "userId" | "meta"> & {
  organizationId: string | null;
  projectId: string | null;
  type: AlertActivityType;
  status: "info";
  dedupeKey: string;
};

@singleton()
export class ActivityService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly activityRepository: ActivityRepository,
    private readonly authService: AuthService,
    private readonly jobQueueService: JobQueueService,
    private readonly activityInstrumentation: ActivityInstrumentationService,
    private readonly organizationContextResolver: OrganizationContextResolver,
    private readonly userRepository: UserRepository,
    private readonly txService: TxService,
    private readonly executionContextService: ExecutionContextService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: ActivityService.name });
  }

  /** The action has already happened by the time it is recorded, so a failed write is logged rather than failing the request that performed it. */
  async record(activity: FiledActivity): Promise<void> {
    try {
      const create = async () => await this.activityRepository.createUnlessDuplicate(activity);
      const recorded = (await create()) ?? (activity.dedupeKey ? await this.#replacingClosedAlert(activity, create) : undefined);
      if (recorded) this.activityInstrumentation.trackRecorded(recorded);
      else this.#logger.info({ event: "ACTIVITY_RECORD_DEDUPED", userId: activity.userId, type: activity.type, dedupeKey: activity.dedupeKey });
    } catch (error) {
      this.#logger.error({ event: "ACTIVITY_RECORD_FAILED", userId: activity.userId, type: activity.type, status: activity.status, error });
    }

    await this.#keepPurgeQueued();
  }

  /** Never displaces a row already holding the dedupe key, so a repeated alert stays one entry and a close row keeps the key its deployment-closed alert reports. */
  async addAlert({ organizationId, projectId, ...alert }: NewAlertActivity): Promise<void> {
    if (organizationId && !(await this.#canStillSee(alert.userId, organizationId, projectId))) {
      this.#logger.info({
        event: "ACTIVITY_ALERT_OUT_OF_REACH",
        userId: alert.userId,
        organizationId,
        projectId,
        type: alert.type,
        alertId: alert.meta.alertId
      });
      return;
    }

    try {
      const added = await this.activityRepository.createUnlessDuplicate({
        ...alert,
        organizationId,
        meta: organizationId ? { ...alert.meta, organizationId } : alert.meta,
        initiator: "system"
      });
      if (added) this.activityInstrumentation.trackRecorded(added);
      else this.#logger.info({ event: "ACTIVITY_ALERT_DEDUPED", userId: alert.userId, type: alert.type, dedupeKey: alert.dedupeKey });
    } catch (error) {
      if (isUnknownUser(error)) throw createError(404, "User not found");
      throw error;
    }

    await this.#keepPurgeQueued();
  }

  async #canStillSee(userId: string, organizationId: string, projectId: string | null): Promise<boolean> {
    const user = await this.userRepository.findById(userId);
    if (!user) throw createError(404, "User not found");

    const context = await this.#contextIn(user, organizationId);

    return !!context && isProjectInScope(projectId, context.projectScope, readableProjectIdsOf);
  }

  async #contextIn(user: UserOutput, organizationId: string): Promise<OrganizationContext | undefined> {
    try {
      return await this.organizationContextResolver.resolveBoundTo(user, organizationId);
    } catch (error) {
      if (isHttpError(error) && [ORGANIZATION_FORBIDDEN_ERROR_CODE, ACCOUNT_TERMINATED_ERROR_CODE].includes(error.errorCode)) return undefined;
      throw error;
    }
  }

  /** Not best-effort, unlike `record`: an activity opened for work still to come must fail the transaction that queues that work, including when another row already holds its dedupe key. */
  async open(activity: FiledActivity & { id: string }): Promise<void> {
    await this.activityRepository.create(activity);
    this.activityInstrumentation.trackOpened(activity);
    await this.#keepPurgeQueued();
  }

  /** Every write to the feed queues the next purge, which queues nothing while one is already waiting; failing to queue it must never fail the write. */
  async #keepPurgeQueued(): Promise<void> {
    try {
      await this.jobQueueService.enqueue(new PurgeExpiredActivities(), purgeExpiredActivitiesOptionsFor(new Date()));
    } catch (error) {
      this.#logger.error({ event: "ACTIVITY_PURGE_QUEUE_FAILED", error });
    }
  }

  async isPending(id: string): Promise<boolean> {
    return (await this.activityRepository.findById(id))?.status === "pending";
  }

  /** A one-click deploy matched again moves its activity on to other providers, which leaves a check queued for the earlier ones nothing to answer. */
  async isPendingOn(id: string, providers: string[]): Promise<boolean> {
    const activity = await this.activityRepository.findById(id);
    if (activity?.status !== "pending") return false;

    const recorded = new Set(activity.meta.providers);
    return recorded.size === new Set(providers).size && providers.every(provider => recorded.has(provider));
  }

  /** A later attempt at the same action on the same deployment that succeeded answers what this pending one left open. */
  async isOvertakenBySuccess(id: string): Promise<boolean> {
    const activity = await this.activityRepository.findById(id);
    if (!activity?.meta.dseq) return false;

    return await this.activityRepository.hasSucceededSince({
      userId: activity.userId,
      type: activity.type,
      dseq: activity.meta.dseq,
      since: activity.createdAt
    });
  }

  async findByDedupeKey(userId: string, dedupeKey: string): Promise<ActivityOutput | undefined> {
    return await this.activityRepository.findOneBy({ userId, dedupeKey });
  }

  /** Guarded on `pending` unless told otherwise, so a late or repeated settle never overwrites an outcome already recorded nor deletes an alert for nothing; when another close already holds the dedupe key, the row still settles without it. */
  async settle(id: string, outcome: ActivityOutcome, { from = ["pending"] }: { from?: ActivityStatus[] } = {}): Promise<boolean> {
    const settled = await this.#writeOutcome(id, outcome, from);
    if (!settled) return false;

    this.activityInstrumentation.trackSettled(settled);
    return true;
  }

  async #writeOutcome(id: string, { userId, status, meta, dedupeKey }: ActivityOutcome, from: ActivityStatus[]): Promise<ActivityOutput | undefined> {
    const writeHolding = async (heldKey: string | null) => await this.activityRepository.updateByIdIfStatusIn(id, from, { status, meta, dedupeKey: heldKey });

    try {
      return await this.#retriedOverClosedAlert({ userId, dedupeKey }, async () => await writeHolding(dedupeKey));
    } catch (error) {
      if (!isDedupeKeyTaken(error)) throw error;
      this.#logger.info({ event: "ACTIVITY_SETTLE_DEDUPED", activityId: id, status, dedupeKey });
      return await writeHolding(null);
    }
  }

  /** Only a write the dedupe key refused is retried over the alert, because a write that no longer applies must leave the alert in place. */
  async #retriedOverClosedAlert<T>(key: Pick<NewActivity, "userId" | "dedupeKey">, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (!isDedupeKeyTaken(error)) throw error;
      return await this.#replacingClosedAlert(key, write);
    }
  }

  /** A close takes the dedupe key from the deployment-closed alert that reported it first, because only the close says who closed the deployment and why. */
  async #replacingClosedAlert<T>({ userId, dedupeKey }: Pick<NewActivity, "userId" | "dedupeKey">, write: () => Promise<T>): Promise<T> {
    if (!dedupeKey) return await write();

    return await this.txService.transaction(async () => {
      await this.activityRepository.deleteBy({ userId, dedupeKey, type: "deployment_closed_alert" });
      return await write();
    });
  }

  async list({ limit, cursor, status, type }: { limit: number; cursor?: string; status?: ActivityStatus; type?: ActivityType }): Promise<ActivityPage> {
    const after = cursor ? decodeActivityCursor(cursor) : undefined;
    const rows = await this.activityRepository
      .accessibleBy(this.authService.ability, "read")
      .findPage({ limit: limit + 1, after, status, type, feed: this.#activeFeed });
    const activities = rows.slice(0, limit);
    const hasMore = rows.length > limit;

    return { activities, hasMore, nextCursor: hasMore ? encodeActivityCursor(activities[activities.length - 1]) : null };
  }

  /** A signed-in session opens any of its user's activities, while an API key opens only those its feed lists. */
  async findById(id: string): Promise<ActivityOutput | undefined> {
    const feed = this.executionContextService.get("CURRENT_API_KEY") ? this.#activeFeed : undefined;

    return await this.activityRepository.accessibleBy(this.authService.ability, "read").findByIdListedIn(id, feed);
  }

  async countUnseen(): Promise<number> {
    return await this.activityRepository.accessibleBy(this.authService.ability, "read").countUnseen(this.#activeFeed);
  }

  async markSeen(selection: ActivitySelection): Promise<number> {
    await this.activityRepository.accessibleBy(this.authService.ability, "update").markSeen(selection, this.#activeFeed);
    return await this.countUnseen();
  }

  get #activeFeed(): ActivityFeed | undefined {
    const context = this.executionContextService.get("ORGANIZATION_CONTEXT");
    if (!context) return undefined;

    const keyProjectId = this.executionContextService.get("CURRENT_API_KEY")?.projectId;
    if (!keyProjectId) return context;

    return { ...context, projectIds: context.projectScope.kind === "projects" ? context.projectScope.projectIds : [keyProjectId] };
  }
}
