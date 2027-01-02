import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { ApiKeyRepository } from "@src/auth/repositories/api-key/api-key.repository";
import { AuthService } from "@src/auth/services/auth.service";
import { roundUsdToCentPrecision } from "@src/billing/lib/currency/currency";
import { PaymentMethodRepository, type UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import { DeploymentDepositRepository } from "@src/billing/repositories/deployment-deposit/deployment-deposit.repository";
import { AutoReloadShutoffService } from "@src/billing/services/auto-reload-shutoff/auto-reload-shutoff.service";
import { CloudflareConnectionRepository } from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { OrganizationInvitationRepository } from "@src/organization/repositories/organization-invitation/organization-invitation.repository";
import { PERSONAL_ORGANIZATION_ERROR_CODE } from "@src/organization/services/team-organization/team-organization.service";
import {
  TEAM_ORGANIZATION_DELETED_RETRY_OPTIONS,
  TeamOrganizationDeleted
} from "@src/organization/services/team-organization-deleted/team-organization-deleted.handler";
import { DataKeyRepository } from "@src/secret/repositories/data-key/data-key.repository";
import { TemplateRemovalRepository } from "@src/template-marketplace/repositories/template-removal/template-removal.repository";
import { AccountDeletionEligibilityService } from "@src/user/services/account-deletion-eligibility/account-deletion-eligibility.service";

export const ACTIVE_DEPLOYMENTS_ERROR_CODE = "active_deployments";
export const FORFEIT_ACKNOWLEDGEMENT_REQUIRED_ERROR_CODE = "forfeit_acknowledgement_required";
export const GIT_DEPLOYMENTS_ERROR_CODE = "git_deployments";

type BlockReason = "active_deployments" | "balance_without_forfeit" | "git_deployments";

export type TeamEligibility = { activeDeploymentDseqs: string[]; forfeitableBalanceUsd: number };

export type LockedTeam = { id: string; wallet: UserWalletOutput | undefined };

@singleton()
export class TeamOrganizationDeletionService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly authService: AuthService,
    private readonly executionContextService: ExecutionContextService,
    private readonly eligibilityService: AccountDeletionEligibilityService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly invitationRepository: OrganizationInvitationRepository,
    private readonly apiKeyRepository: ApiKeyRepository,
    private readonly userWalletRepository: UserWalletRepository,
    private readonly paymentMethodRepository: PaymentMethodRepository,
    private readonly deploymentDepositRepository: DeploymentDepositRepository,
    private readonly dataKeyRepository: DataKeyRepository,
    private readonly templateRemovalRepository: TemplateRemovalRepository,
    private readonly autoReloadShutoffService: AutoReloadShutoffService,
    private readonly jobQueueService: JobQueueService,
    private readonly txService: TxService,
    private readonly appRepository: AppRepository,
    private readonly cloudflareConnectionRepository: CloudflareConnectionRepository,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: TeamOrganizationDeletionService.name });
  }

  async delete(id: string, { acknowledgedForfeitUsd }: { acknowledgedForfeitUsd: number }): Promise<void> {
    this.#assertActiveTeam(id);
    this.authService.throwUnlessCan("delete", "Organization", { id });
    const { id: userId } = this.authService.currentUser;

    const { forfeitableBalanceUsd } = await this.txService.transaction(async () => {
      const team = await this.lockForDeletion(id);

      if (!team) {
        throw createError(404, "Organization not found");
      }

      const eligibility = await this.assess(team);
      await this.#assertNoGitDeployments(userId, id);
      this.#assertDeletable(userId, id, eligibility, acknowledgedForfeitUsd);
      await this.erase(team, userId);

      return eligibility;
    });

    this.#logger.info({ event: "TEAM_ORGANIZATION_DELETED", userId, organizationId: id, forfeitedBalanceUsd: forfeitableBalanceUsd });
  }

  /** Locks the team, which a deposit being recorded holds, then its wallet, which a settling card payment holds, so an assessment made under them sees what either commits. */
  async lockForDeletion(id: string): Promise<LockedTeam | undefined> {
    if (!(await this.organizationRepository.findOneByAndLock({ id, type: "team", deletedAt: null }))) {
      return undefined;
    }

    return { id, wallet: await this.userWalletRepository.unscoped("organization-deletion").findOneByAndLock({ organizationId: id }) };
  }

  /** Reads the team as it stands without locking anything, for showing what deleting it would take. */
  async assessUnlocked(id: string): Promise<TeamEligibility> {
    return await this.assess({ id, wallet: await this.userWalletRepository.unscoped("organization-deletion").findOneByOrganizationId(id) });
  }

  /** A deposit still being signed counts as a running deployment, since the chain may include it after the team is gone. */
  async assess({ id, wallet }: LockedTeam): Promise<TeamEligibility> {
    const [{ activeDeploymentDseqs, forfeitableBalanceUsd }, pendingDseqs] = await Promise.all([
      this.eligibilityService.assessWallet(wallet),
      this.deploymentDepositRepository.unscoped("organization-deletion").findPendingDseqsOf(id)
    ]);

    return { activeDeploymentDseqs: [...new Set([...activeDeploymentDseqs, ...pendingDseqs])], forfeitableBalanceUsd };
  }

  /** A deleted team can no longer be selected, so a Git deployment left in it could never be deleted and would keep its creator's account from being deleted. */
  async #assertNoGitDeployments(userId: string, id: string): Promise<void> {
    const gitDeploymentCount = await this.appRepository.unscoped("organization-deletion").countIn(id);

    if (gitDeploymentCount === 0) return;

    this.#reportBlocked(userId, id, "git_deployments");
    throw createError(409, "Delete the organization's Git deployments before deleting it.", {
      errorCode: GIT_DEPLOYMENTS_ERROR_CODE,
      data: { gitDeploymentCount }
    });
  }

  #assertDeletable(userId: string, id: string, { activeDeploymentDseqs, forfeitableBalanceUsd }: TeamEligibility, acknowledgedForfeitUsd: number): void {
    if (activeDeploymentDseqs.length > 0) {
      this.#reportBlocked(userId, id, "active_deployments");
      throw createError(409, "Close the organization's active deployments before deleting it.", {
        errorCode: ACTIVE_DEPLOYMENTS_ERROR_CODE,
        data: { activeDeploymentCount: activeDeploymentDseqs.length, dseqs: activeDeploymentDseqs }
      });
    }

    if (roundUsdToCentPrecision(acknowledgedForfeitUsd) < forfeitableBalanceUsd) {
      this.#reportBlocked(userId, id, "balance_without_forfeit");
      throw createError(400, "Deleting this organization forfeits its remaining credits. Acknowledge the forfeit to continue.", {
        errorCode: FORFEIT_ACKNOWLEDGEMENT_REQUIRED_ERROR_CODE,
        data: { balanceUsd: forfeitableBalanceUsd }
      });
    }
  }

  /** Marks the row deleted rather than removing it, so what the team paid and deployed stays on record; its data keys go, so what was sealed for it does not, and its templates are removed as their owner deleting them would. */
  async erase({ id: organizationId, wallet }: LockedTeam, deletedByUserId: string): Promise<void> {
    const deletedAt = new Date();

    await this.organizationRepository.updateById(organizationId, { deletedAt });
    const dataKeyCount = await this.dataKeyRepository.deleteAllOfOrganization(organizationId);
    this.txService.afterCommit(() => this.#logger.info({ event: "TEAM_ORGANIZATION_DATA_KEYS_DESTROYED", organizationId, dataKeyCount }));
    await this.invitationRepository
      .unscoped("organization-deletion")
      .updateBy({ organizationId, status: "pending" }, { status: "revoked", revokedAt: deletedAt });
    await this.apiKeyRepository.unscoped("organization-deletion").deleteBy({ organizationId });
    await this.cloudflareConnectionRepository.unscoped("organization-deletion").deleteBy({ organizationId });
    await this.templateRemovalRepository.removeAllOfOrganization(organizationId, "owner");
    await this.paymentMethodRepository.unscoped("organization-deletion").deleteBy({ organizationId });
    if (wallet) await this.autoReloadShutoffService.turnOff(wallet, "organization-deletion");
    await this.jobQueueService.enqueue(new TeamOrganizationDeleted({ organizationId, deletedByUserId }), TEAM_ORGANIZATION_DELETED_RETRY_OPTIONS);
  }

  #assertActiveTeam(id: string): void {
    const context = this.executionContextService.get("ORGANIZATION_CONTEXT");

    if (context?.organizationId !== id) {
      throw createError(404, "Organization not found");
    }

    if (context.organizationType === "personal") {
      throw createError(403, "A personal organization is deleted only along with its account", { errorCode: PERSONAL_ORGANIZATION_ERROR_CODE });
    }
  }

  #reportBlocked(userId: string, organizationId: string, reason: BlockReason): void {
    this.#logger.info({ event: "TEAM_ORGANIZATION_DELETION_BLOCKED", userId, organizationId, reason });
  }
}
