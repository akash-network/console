import { z } from "@hono/zod-openapi";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import { WalletInitializerService } from "@src/billing/services/wallet-initializer/wallet-initializer.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { PERSONAL_ORGANIZATION_SLUG_PREFIX } from "@src/organization/lib/personal-organization/personal-organization";
import { slugCandidates, toSlug } from "@src/organization/lib/slug/slug";
import { ORGANIZATION_CONFIG, type OrganizationConfig } from "@src/organization/providers/config.provider";
import { type OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";
import { ProjectRepository } from "@src/organization/repositories/project/project.repository";
import type { CallerMembership } from "@src/organization/services/organization/organization.service";
import { OrganizationActivityService } from "@src/organization/services/organization-activity/organization-activity.service";
import type { OrganizationContext } from "@src/organization/types/organization-context";

export const ORGANIZATION_NAME_TAKEN_ERROR_CODE = "organization_name_taken";
export const ORGANIZATION_LIMIT_REACHED_ERROR_CODE = "organization_limit_reached";
export const PERSONAL_ORGANIZATION_ERROR_CODE = "personal_organization";

export const FALLBACK_ORGANIZATION_SLUG_PREFIX = "organization";
export const TEAM_SLUG_PREFIX = "team";

const uuidSchema = z.string().uuid();

@singleton()
export class TeamOrganizationService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly authService: AuthService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly organizationMemberRepository: OrganizationMemberRepository,
    private readonly projectRepository: ProjectRepository,
    private readonly walletInitializerService: WalletInitializerService,
    private readonly organizationActivityService: OrganizationActivityService,
    private readonly executionContextService: ExecutionContextService,
    private readonly txService: TxService,
    @inject(ORGANIZATION_CONFIG) private readonly config: OrganizationConfig,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: TeamOrganizationService.name });
  }

  /** The organization, its owner membership, default project and wallet commit together, so none of them can exist without the others. */
  async create(name: string): Promise<CallerMembership> {
    const { id: userId } = this.authService.currentUser;

    const organization = await this.txService.transaction(async () => {
      await this.organizationRepository.lockUserForOrganizationChanges(userId);
      await this.#assertBelowCreationLimit(userId);
      await this.#assertNameFree(userId, name);
      const team = await this.#provisionTeam(name, userId);
      await this.organizationActivityService.recordTeamCreated({
        organizationId: team.id,
        type: "organization_created",
        actorUserId: userId,
        payload: { organizationName: team.name }
      });

      return team;
    });

    this.#logger.info({ event: "TEAM_ORGANIZATION_CREATED", userId, organizationId: organization.id });

    return { role: "owner", organization, isActive: false };
  }

  async rename(id: string, name: string): Promise<CallerMembership> {
    const context = this.#activeOrganization(id);
    this.#assertNotLimitedToProject();
    const { id: userId } = this.authService.currentUser;

    const organization = await this.txService.transaction(async () => {
      const repository = this.organizationRepository.accessibleBy(this.authService.ability, "update");
      const current = await repository.findOneByAndLock({ id, deletedAt: null }, { strength: "no key update" });

      if (!current) {
        throw organizationNotFound();
      }

      await this.organizationRepository.lockUserForOrganizationChanges(userId);
      await this.#assertNameFree(userId, name, id);
      const renamed = await repository.updateBy({ id, deletedAt: null }, { name }, { returning: true });

      if (!renamed) {
        throw organizationNotFound();
      }

      if (renamed.name !== current.name) {
        await this.organizationActivityService.record({
          organizationId: id,
          type: "organization_renamed",
          actorUserId: userId,
          payload: { fromName: current.name, toName: renamed.name }
        });
      }

      return renamed;
    });

    return { role: context.role, organization, isActive: true };
  }

  async #provisionTeam(name: string, userId: string): Promise<OrganizationOutput> {
    const organization = await this.organizationRepository.createTeamWithFirstFreeSlug({ name, createdByUserId: userId }, organizationSlugCandidates(name));

    if (!organization) {
      throw new Error("Every slug candidate for the organization is taken");
    }

    await this.organizationMemberRepository.unscoped("organization-creation").create({ organizationId: organization.id, userId, role: "owner" });
    await this.projectRepository.unscoped("organization-creation").createDefaultUnlessExists({ organizationId: organization.id, createdByUserId: userId });
    await this.walletInitializerService.ensureTeamWallet(organization, userId);

    return organization;
  }

  async #assertBelowCreationLimit(userId: string): Promise<void> {
    const limit = this.authService.currentUser.teamOrganizationLimit ?? this.config.TEAM_ORGANIZATIONS_PER_USER_LIMIT;
    if ((await this.organizationRepository.countLiveTeamsCreatedBy(userId)) < limit) return;

    this.#logger.info({ event: "ORGANIZATION_LIMIT_REACHED", userId, limit });
    throw createError(403, "You have reached the number of organizations you can create", {
      errorCode: ORGANIZATION_LIMIT_REACHED_ERROR_CODE,
      data: { limit }
    });
  }

  async #assertNameFree(userId: string, name: string, exceptOrganizationId?: string): Promise<void> {
    if (await this.organizationMemberRepository.isMemberOfOrganizationNamed(userId, name, exceptOrganizationId)) {
      throw createError(409, "You already belong to an organization with this name", { errorCode: ORGANIZATION_NAME_TAKEN_ERROR_CODE });
    }
  }

  #assertNotLimitedToProject(): void {
    if (this.executionContextService.get("CURRENT_API_KEY")?.projectId) {
      throw createError(403, "An API key limited to a project cannot manage organizations");
    }
  }

  #activeOrganization(id: string): OrganizationContext {
    const context = this.executionContextService.get("ORGANIZATION_CONTEXT");

    if (context?.organizationId !== id) {
      throw organizationNotFound();
    }

    if (context.organizationType === "personal") {
      throw createError(403, "A personal organization cannot be renamed", { errorCode: PERSONAL_ORGANIZATION_ERROR_CODE });
    }

    return context;
  }
}

/** The organization header takes an id or a slug, so a team slug never reads as an id or as a personal organization's slug. */
function organizationSlugCandidates(name: string): string[] {
  const slug = toSlug(name);
  const isReserved = uuidSchema.safeParse(slug).success || slug.startsWith(PERSONAL_ORGANIZATION_SLUG_PREFIX);

  return slugCandidates(isReserved ? `${TEAM_SLUG_PREFIX} ${name}` : name, FALLBACK_ORGANIZATION_SLUG_PREFIX);
}

function organizationNotFound() {
  return createError(404, "Organization not found");
}
