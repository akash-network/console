import { guard, MongoQuery } from "@ucast/mongo2js";
import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { Job, JOB_NAME, JobHandler, JobPayload, type JobPermissions } from "@src/core/services/job-queue/job-queue.service";
import {
  IsResolved,
  NotificationDataResolverService,
  ResolvedMarker
} from "@src/notifications/services/notification-data-resolver/notification-data-resolver.service";
import { UserOutput, UserRepository } from "@src/user/repositories";
import { CreateNotificationInput, NotificationService } from "../notification/notification.service";
import { afterTrialEndsNotification } from "../notification-templates/after-trial-ends-notification";
import { beforeCloseTrialDeploymentNotification } from "../notification-templates/before-close-trial-deployment";
import { beforeTrialEndsNotification } from "../notification-templates/before-trial-ends-notification";
import { cloudflareDisconnectedNotification } from "../notification-templates/cloudflare-disconnected-notification";
import { deploymentFailoverNotification } from "../notification-templates/deployment-failover-notification";
import { firstPurchaseBonusGrantedNotification } from "../notification-templates/first-purchase-bonus-granted-notification";
import { providerUnreachableClosedNotification } from "../notification-templates/provider-unreachable-closed";
import { startTrialNotification } from "../notification-templates/start-trial-notification";
import { trialDeploymentClosedNotification } from "../notification-templates/trial-deployment-closed";
import { trialEndedNotification } from "../notification-templates/trial-ended-notification";
import { trialFirstDeploymentLeaseCreatedNotification } from "../notification-templates/trial-first-deployment-lease-created-notification";

const notificationTemplates = {
  trialEnded: trialEndedNotification,
  beforeTrialEnds: beforeTrialEndsNotification,
  afterTrialEnds: afterTrialEndsNotification,
  startTrial: startTrialNotification,
  beforeCloseTrialDeployment: beforeCloseTrialDeploymentNotification,
  trialDeploymentClosed: trialDeploymentClosedNotification,
  trialFirstDeploymentLeaseCreated: trialFirstDeploymentLeaseCreatedNotification,
  firstPurchaseBonusGranted: firstPurchaseBonusGrantedNotification,
  providerUnreachableClosed: providerUnreachableClosedNotification,
  deploymentFailover: deploymentFailoverNotification,
  cloudflareDisconnected: cloudflareDisconnectedNotification
};

type NotificationTemplates = typeof notificationTemplates;
type GenericNotificationTemplate = (user: UserOutput, vars?: Record<string, unknown>) => CreateNotificationInput;

export class NotificationJob<T extends keyof NotificationTemplates = keyof NotificationTemplates> implements Job {
  static readonly [JOB_NAME] = "NotificationJob";
  readonly name = NotificationJob[JOB_NAME];
  readonly version = 1;

  constructor(
    public readonly data: {
      template: T;
      userId: UserOutput["id"];
      conditions?: MongoQuery<UserOutput>;
    } & TemplateVarsParameter<NotificationTemplates[T]>
  ) {}
}

@singleton()
export class NotificationHandler implements JobHandler<NotificationJob> {
  public readonly accepts = NotificationJob;

  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly notificationService: NotificationService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger,
    private readonly userRepository: UserRepository,
    private readonly notificationDataResolver: NotificationDataResolverService
  ) {
    this.logger = createLogger({ context: NotificationHandler.name });
  }

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle<T extends keyof NotificationTemplates>(payload: JobPayload<NotificationJob<T>>): Promise<void> {
    const notificationTemplate = notificationTemplates[payload.template] as GenericNotificationTemplate;
    if (!notificationTemplate) {
      this.logger.error({
        event: "UNKNOWN_NOTIFICATION_TYPE",
        type: payload.template
      });
      return;
    }

    const user = await this.userRepository.findById(payload.userId);
    if (!user || !user.email) {
      this.logger.warn({
        event: "NOTIFICATION_SEND_FAILED",
        userId: payload.userId,
        reason: "User or email not found"
      });
      return;
    }

    if (payload.conditions && !guard<UserOutput>(payload.conditions)(user)) {
      this.logger.warn({
        event: "USER_CONDITIONS_MISTMATCH",
        userId: user.id,
        conditions: payload.conditions
      });
      return;
    }

    const vars = await this.notificationDataResolver.resolve(user, payload.vars);
    await this.notificationService.createNotification(notificationTemplate(user, vars));
  }
}

type MarkResolvedFields<T> = {
  [K in keyof T]: IsResolved<T[K]> extends true ? ResolvedMarker : T[K];
};

export type TemplateVarsParameter<T extends NotificationTemplates[keyof NotificationTemplates]> = Parameters<T>["length"] extends 0 | 1
  ? { vars?: undefined }
  : { vars: MarkResolvedFields<Parameters<T>[1]> };
