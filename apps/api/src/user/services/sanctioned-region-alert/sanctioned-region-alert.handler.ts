import type { HttpClient } from "@akashnetwork/http-sdk";
import { inject, singleton } from "tsyringe";

import { SLACK_WEBHOOK_HTTP_CLIENT } from "@src/billing/providers/slack-webhook-client.provider";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { type CreateLogger, type JobHandler, type JobPayload, type JobPermissions, LOGGER_FACTORY } from "@src/core";
import { UserRepository } from "@src/user/repositories/user/user.repository";
import { UserConfigService } from "@src/user/services/user-config/user-config.service";
import { AlertSanctionedRegionAccess } from "./sanctioned-region-alert.job";
import { buildSanctionedRegionAlertMessage } from "./sanctioned-region-alert-message";

@singleton()
export class AlertSanctionedRegionAccessHandler implements JobHandler<AlertSanctionedRegionAccess> {
  public readonly accepts = AlertSanctionedRegionAccess;

  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly userRepository: UserRepository,
    private readonly billingConfig: BillingConfigService,
    private readonly config: UserConfigService,
    @inject(SLACK_WEBHOOK_HTTP_CLIENT) private readonly slackWebhookClient: HttpClient,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: AlertSanctionedRegionAccessHandler.name });
  }

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle({ userId, access, outcome, detectedAt }: JobPayload<AlertSanctionedRegionAccess>): Promise<void> {
    const webhookUrl = this.config.get("SANCTIONED_REGION_SLACK_WEBHOOK_URL");

    if (!webhookUrl) {
      this.logger.warn({ event: "SANCTIONED_REGION_ALERT_SKIPPED", reason: "NO_WEBHOOK_URL", userId, outcome });
      return;
    }

    const account = await this.userRepository.findById(userId);
    const message = buildSanctionedRegionAlertMessage({
      account,
      userId,
      access,
      outcome,
      detectedAt,
      adminUrl: this.billingConfig.get("CONSOLE_ADMIN_URL")
    });

    await this.slackWebhookClient.post(webhookUrl, message);
  }
}
