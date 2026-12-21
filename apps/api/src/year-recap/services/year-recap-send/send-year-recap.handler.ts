import { inject, singleton } from "tsyringe";

import { type CreateLogger, type JobHandler, type JobPayload, type JobPermissions, LOGGER_FACTORY } from "@src/core";
import { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import { yearRecapNotification } from "@src/notifications/services/notification-templates/year-recap-notification";
import { PromotionalNotificationService } from "@src/notifications/services/promotional-notification/promotional-notification.service";
import { UserRepository } from "@src/user/repositories";
import { yearRecapWindow } from "@src/year-recap/lib/year-recap-window/year-recap-window";
import { YearRecapService } from "@src/year-recap/services/year-recap/year-recap.service";
import { SendYearRecap } from "./send-year-recap.job";

@singleton()
export class SendYearRecapHandler implements JobHandler<SendYearRecap> {
  public readonly accepts = SendYearRecap;

  /** With the per-person singletonKey, keeps a recap queued twice from running twice at once; the notifications service then delivers a notification id once. */
  public readonly policy = "exclusive";

  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly yearRecapService: YearRecapService,
    private readonly userRepository: UserRepository,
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

    const outcome = await this.promotionalNotificationService.send(
      user,
      yearRecapNotification(user, { view, consoleUrl: this.deploymentConfigService.get("DEPLOY_WEB_BASE_URL") })
    );
    if (outcome === "unsubscribe_unavailable") throw new Error("Year recap cannot be sent without an unsubscribe link");

    this.#logger.info({ event: "YEAR_RECAP_HANDLED", userId, year, outcome });
  }
}
