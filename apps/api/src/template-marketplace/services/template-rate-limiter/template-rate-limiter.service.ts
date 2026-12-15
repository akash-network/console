import { singleton } from "tsyringe";

import { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { createRateLimitError, findLastingRefusal, type RateLimitRefusal } from "@src/template-marketplace/lib/rate-limit/rate-limit-error";
import { InjectTemplateMarketplaceConfig, type TemplateMarketplaceConfig } from "@src/template-marketplace/providers/config.provider";
import {
  type RateLimitedActor,
  type RateLimitedTemplateAction,
  type RateLimitScope,
  TemplateRateLimitRepository
} from "@src/template-marketplace/repositories/template-rate-limit/template-rate-limit.repository";
import { UserRepository } from "@src/user/repositories";

export type { RateLimitedActor };

type ActionLimits = { counted: string; windowSeconds: number; maxPerUser: number; maxPerOrganization: number };

@singleton()
export class TemplateRateLimiterService {
  constructor(
    private readonly templateRateLimitRepository: TemplateRateLimitRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly userRepository: UserRepository,
    @InjectTemplateMarketplaceConfig() private readonly config: TemplateMarketplaceConfig
  ) {}

  /** Call it inside the transaction that does the action, so a rollback takes the record back; it locks the organization row, then the user row, so parallel requests cannot all fit under one count. */
  async recordWithinLimits(action: RateLimitedTemplateAction, actor: RateLimitedActor): Promise<void> {
    const { userId, organizationId } = actor;
    await this.organizationRepository.findOneByAndLock({ id: organizationId }, { strength: "no key update" });
    await this.userRepository.findOneByAndLock({ id: userId }, { strength: "no key update" });
    const { counted, windowSeconds, maxPerUser, maxPerOrganization } = this.#limitsOf(action);
    const refusals = [
      await this.#findRefusal(action, { userId }, { counted, scope: "user", max: maxPerUser, windowSeconds }),
      await this.#findRefusal(action, { organizationId }, { counted, scope: "organization", max: maxPerOrganization, windowSeconds })
    ].filter(refusal => refusal !== undefined);
    const lasting = findLastingRefusal(refusals);

    if (lasting) throw createRateLimitError(action, lasting);

    await this.templateRateLimitRepository.pruneOutsideWindow(action, organizationId, windowSeconds);
    await this.templateRateLimitRepository.record(action, actor);
  }

  async #findRefusal(
    action: RateLimitedTemplateAction,
    scope: RateLimitScope,
    limit: Omit<RateLimitRefusal, "retryAfterSeconds">
  ): Promise<RateLimitRefusal | undefined> {
    const retryAfterSeconds = await this.templateRateLimitRepository.findSecondsUntilRoom(action, scope, limit);

    return retryAfterSeconds === undefined ? undefined : { ...limit, retryAfterSeconds };
  }

  #limitsOf(action: RateLimitedTemplateAction): ActionLimits {
    const config = this.config;

    return {
      create: {
        counted: "new templates",
        windowSeconds: config.TEMPLATE_CREATE_LIMIT_WINDOW_SECONDS,
        maxPerUser: config.TEMPLATE_CREATE_LIMIT_PER_USER,
        maxPerOrganization: config.TEMPLATE_CREATE_LIMIT_PER_ORGANIZATION
      },
      version: {
        counted: "saved versions",
        windowSeconds: config.TEMPLATE_VERSION_LIMIT_WINDOW_SECONDS,
        maxPerUser: config.TEMPLATE_VERSION_LIMIT_PER_USER,
        maxPerOrganization: config.TEMPLATE_VERSION_LIMIT_PER_ORGANIZATION
      },
      publish: {
        counted: "published templates",
        windowSeconds: config.TEMPLATE_PUBLISH_LIMIT_WINDOW_SECONDS,
        maxPerUser: config.TEMPLATE_PUBLISH_LIMIT_PER_USER,
        maxPerOrganization: config.TEMPLATE_PUBLISH_LIMIT_PER_ORGANIZATION
      },
      report: {
        counted: "template reports",
        windowSeconds: config.TEMPLATE_REPORT_LIMIT_WINDOW_SECONDS,
        maxPerUser: config.TEMPLATE_REPORT_LIMIT_PER_USER,
        maxPerOrganization: config.TEMPLATE_REPORT_LIMIT_PER_ORGANIZATION
      }
    }[action];
  }
}
