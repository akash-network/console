import { inject, singleton } from "tsyringe";

import { type CreateLogger, type JobHandler, type JobPayload, type JobPermissions, LOGGER_FACTORY } from "@src/core";
import { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import { yearRecapNotification } from "@src/notifications/services/notification-templates/year-recap-notification";
import {
  type PromotionalNotificationOutcome,
  PromotionalNotificationService
} from "@src/notifications/services/promotional-notification/promotional-notification.service";
import { type UserOutput, UserRepository } from "@src/user/repositories";
import type { YearRecapView } from "@src/year-recap/lib/year-recap-view/year-recap-view";
import { yearRecapWindow } from "@src/year-recap/lib/year-recap-window/year-recap-window";
import { YearRecapSendRepository } from "@src/year-recap/repositories/year-recap-send/year-recap-send.repository";
import { YearRecapService } from "@src/year-recap/services/year-recap/year-recap.service";
import { SendYearRecap } from "./send-year-recap.job";

@singleton()
export class SendYearRecapHandler implements JobHandler<SendYearRecap> {
  public readonly accepts = SendYearRecap;

  /** With the per-person singletonKey, keeps a recap queued twice from running twice at once. */
  public readonly policy = "exclusive";

  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly yearRecapService: YearRecapService,
    private readonly userRepository: UserRepository,
    private readonly yearRecapSendRepository: YearRecapSendRepository,
    private readonly promotionalNotificationService: PromotionalNotificationService,
    private readonly deploymentConfigService: DeploymentConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: SendYearRecapHandler.name });
  }

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle({ userId, address, year, builders, topPercent }: JobPayload<SendYearRecap>): Promise<void> {
    const user = await this.userRepository.findById(userId);
    if (!user) {
      this.#logger.info({ event: "YEAR_RECAP_SKIPPED", userId, year, reason: "user_not_found" });
      return;
    }

    const view = await this.yearRecapService.viewFor({ user, address, window: yearRecapWindow(year), standing: { builders, topPercent } });
    if (!view) {
      this.#logger.info({ event: "YEAR_RECAP_SKIPPED", userId, year, reason: "no_deployments" });
      return;
    }

    if (!(await this.yearRecapSendRepository.claim(user.id, year, new Date()))) {
      this.#logger.info({ event: "YEAR_RECAP_SKIPPED", userId, year, reason: "already_sent" });
      return;
    }

    const outcome = await this.#sendOrReleaseClaim(user, view);
    this.#logger.info({ event: "YEAR_RECAP_HANDLED", userId, year, outcome });
  }

  /** Keeps the claim only for an email that went out, so a person skipped for now still gets the recap on a later send. */
  async #sendOrReleaseClaim(user: UserOutput, view: YearRecapView): Promise<PromotionalNotificationOutcome> {
    try {
      const outcome = await this.promotionalNotificationService.send(
        user,
        yearRecapNotification(user, { view, consoleUrl: this.deploymentConfigService.get("DEPLOY_WEB_BASE_URL") })
      );
      if (outcome === "unsubscribe_unavailable") throw new Error("Year recap cannot be sent without an unsubscribe link");
      if (outcome !== "sent") await this.yearRecapSendRepository.release(user.id, view.year);

      return outcome;
    } catch (error) {
      await this.yearRecapSendRepository.release(user.id, view.year);
      throw error;
    }
  }
}
