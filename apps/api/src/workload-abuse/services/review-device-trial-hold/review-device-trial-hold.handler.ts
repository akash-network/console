import type { HttpClient } from "@akashnetwork/http-sdk";
import { inject, singleton } from "tsyringe";

import { SLACK_WEBHOOK_HTTP_CLIENT } from "@src/billing/providers/slack-webhook-client.provider";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { type Job, JOB_NAME, type JobHandler, type JobPayload, type JobPermissions } from "@src/core";
import { type UserOutput, UserRepository } from "@src/user/repositories";
import { buildDeviceTrialHoldReviewMessage } from "@src/workload-abuse/services/review-trial-signup/trial-signup-review-message";
import { WorkloadAbuseConfigService } from "@src/workload-abuse/services/workload-abuse-config/workload-abuse-config.service";

export class ReviewDeviceTrialHold implements Job {
  static readonly [JOB_NAME] = "ReviewDeviceTrialHold";
  readonly name = ReviewDeviceTrialHold[JOB_NAME];
  readonly version = 1;

  constructor(
    public readonly data: {
      userId: UserOutput["id"];
      windowDays: number;
    }
  ) {}
}

/** pg-boss deletes a finished job row after 7 days, so a longer throttle would not hold. */
export const REVIEW_DEVICE_TRIAL_HOLD_THROTTLE_SECONDS = 7 * 24 * 60 * 60;

export function reviewDeviceTrialHoldKeyFor(userId: UserOutput["id"]): string {
  return `reviewDeviceTrialHold.${userId}`;
}

@singleton()
export class ReviewDeviceTrialHoldHandler implements JobHandler<ReviewDeviceTrialHold> {
  public readonly accepts = ReviewDeviceTrialHold;

  public readonly concurrency = 2;

  public readonly policy = "stately";

  constructor(
    private readonly userRepository: UserRepository,
    private readonly workloadAbuseConfig: WorkloadAbuseConfigService,
    private readonly billingConfig: BillingConfigService,
    @inject(SLACK_WEBHOOK_HTTP_CLIENT) private readonly slackWebhookClient: HttpClient
  ) {}

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle({ userId, windowDays }: JobPayload<ReviewDeviceTrialHold>): Promise<void> {
    const webhookUrl = this.workloadAbuseConfig.get("WORKLOAD_ABUSE_SIGNUP_REVIEW_SLACK_WEBHOOK_URL");
    if (!webhookUrl) return;

    const user = await this.userRepository.findById(userId);
    if (!user?.lastFingerprint) return;

    const trialAccounts = await this.userRepository.findGrantedTrialByFingerprint(user.lastFingerprint, user.id, windowDays);
    if (!trialAccounts.length) return;

    const message = buildDeviceTrialHoldReviewMessage({ account: user, windowDays, trialAccounts, adminUrl: this.billingConfig.get("CONSOLE_ADMIN_URL") });
    await this.slackWebhookClient.post(webhookUrl, message);
  }
}
