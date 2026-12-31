import { inject, singleton } from "tsyringe";

import { type CreateLogger, JobQueueService, LOGGER_FACTORY } from "@src/core";
import { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import { PRE_RENDERED_EMAIL_PLACEHOLDERS, yearRecapNotification } from "@src/notifications/services/notification-templates/year-recap-notification";
import { UserRepository } from "@src/user/repositories";
import { yearRecapWindow } from "@src/year-recap/lib/year-recap-window/year-recap-window";
import { YearRecapAudienceRepository } from "@src/year-recap/repositories/year-recap-audience/year-recap-audience.repository";
import { type YearRecapBuilder, YearRecapService } from "@src/year-recap/services/year-recap/year-recap.service";
import { SendYearRecap, sendYearRecapKeyFor } from "./send-year-recap.job";

export interface YearRecapAudience {
  year: number;
  /** Narrows the recap to the accounts with these emails, to try it on a few people first. */
  emails?: string[];
  /** Narrows the recap to this many of the most active builders, for a staged send. */
  top?: number;
}

export interface YearRecapPreview {
  userId: string;
  email: string | null;
  deployments: number;
  html: string;
}

@singleton()
export class YearRecapCampaignService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly yearRecapService: YearRecapService,
    private readonly userRepository: UserRepository,
    private readonly audienceRepository: YearRecapAudienceRepository,
    private readonly jobQueueService: JobQueueService,
    private readonly deploymentConfigService: DeploymentConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: YearRecapCampaignService.name });
  }

  /** Queues one recap per builder; whether a person can be emailed is decided when their job runs. */
  async send({ dryRun, ...audience }: YearRecapAudience & { dryRun: boolean }): Promise<{ builders: number; recipients: number; enqueued: number }> {
    const { builders, recipients } = await this.#findRecipients(audience);
    const result = {
      builders: builders.length,
      recipients: recipients.length,
      enqueued: dryRun ? 0 : await this.#enqueue(audience.year, builders.length, recipients)
    };

    this.#logger.info({ event: "YEAR_RECAP_CAMPAIGN", year: audience.year, ...result, dryRun });

    return result;
  }

  /** Renders the exact emails a send would queue, with the links the notifications service fills in left inert. */
  async preview(audience: YearRecapAudience): Promise<YearRecapPreview[]> {
    const { builders, recipients } = await this.#findRecipients(audience);
    const consoleUrl = this.deploymentConfigService.get("DEPLOY_WEB_BASE_URL");
    const previews: YearRecapPreview[] = [];

    for (const { userId, address, deployments, topPercent } of recipients) {
      const user = await this.userRepository.findById(userId);
      const view =
        user &&
        (await this.yearRecapService.viewFor({ user, address, window: yearRecapWindow(audience.year), standing: { builders: builders.length, topPercent } }));
      if (!user || !view) continue;

      const { html } = yearRecapNotification(user, { view, consoleUrl }).payload;
      previews.push({ userId, email: user.email, deployments, html: withInertPlaceholders(html!) });
    }

    return previews;
  }

  /** Everyone still counts towards the community size and the ranks, however narrow the audience. */
  async #findRecipients({ year, emails, top }: YearRecapAudience): Promise<{ builders: YearRecapBuilder[]; recipients: YearRecapBuilder[] }> {
    const builders = await this.yearRecapService.findBuilders(yearRecapWindow(year));
    const userIds = emails && new Set(await this.audienceRepository.findUserIdsByEmails(emails));
    const named = userIds ? builders.filter(builder => userIds.has(builder.userId)) : builders;

    return { builders, recipients: top === undefined ? named : named.slice(0, top) };
  }

  async #enqueue(year: number, builders: number, recipients: YearRecapBuilder[]): Promise<number> {
    let enqueued = 0;

    for (const { userId, address, topPercent } of recipients) {
      const job = new SendYearRecap({ userId, address, year, builders, topPercent });
      if (await this.jobQueueService.enqueue(job, { singletonKey: sendYearRecapKeyFor(year, userId) })) enqueued += 1;
    }

    return enqueued;
  }
}

function withInertPlaceholders(html: string): string {
  return html.replaceAll(PRE_RENDERED_EMAIL_PLACEHOLDERS.unsubscribeUrl, "#").replaceAll(PRE_RENDERED_EMAIL_PLACEHOLDERS.postalAddress, "");
}
