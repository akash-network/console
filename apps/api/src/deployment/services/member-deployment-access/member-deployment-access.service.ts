import { subject } from "@casl/ability";
import createError, { isHttpError } from "http-errors";
import { inject, singleton } from "tsyringe";

import { AbilityService } from "@src/auth/services/ability/ability.service";
import { type UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { ORGANIZATION_FORBIDDEN_ERROR_CODE } from "@src/core/repositories/org-scoped.repository";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { OrganizationContextResolver } from "@src/organization/services/organization-context/organization-context.resolver";
import type { OrganizationContext } from "@src/organization/types/organization-context";
import { ACCOUNT_TERMINATED_ERROR_CODE } from "@src/user/lib/account-status/account-status";
import { type UserOutput, UserRepository } from "@src/user/repositories";

export const ACCESS_REVOKED_ERROR_CODE = "access_revoked";

/** A signature a job queued for a member is about to make; `walletId` is absent when it signs with the member's own wallet. */
export type MemberSigning = { userId: string; walletId?: number; dseq: string };

type AccessRevocation = "wallet_gone" | "wallet_of_another_user" | "user_gone" | "not_a_member" | "cannot_sign" | "outside_project_scope";

export function isAccessRevoked(error: unknown): boolean {
  return isHttpError(error) && error.errorCode === ACCESS_REVOKED_ERROR_CODE;
}

/** Re-runs the checks the request that queued a job ran, against the member's membership, role and project access as they stand now. */
@singleton()
export class MemberDeploymentAccessService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly userWalletRepository: UserWalletRepository,
    private readonly userRepository: UserRepository,
    private readonly organizationContextResolver: OrganizationContextResolver,
    private readonly abilityService: AbilityService,
    private readonly managedSignerService: ManagedSignerService,
    private readonly executionContextService: ExecutionContextService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: MemberDeploymentAccessService.name });
  }

  /** Gates the signature rather than the job: call it right before signing, once the chain shows an earlier attempt landed nothing, so a landed action still settles as it landed. */
  async assertMayStillSign(signing: MemberSigning): Promise<void> {
    const revocation = await this.#revocationOf(signing);

    if (!revocation) return;

    this.#logger.warn({ event: "MEMBER_ACCESS_REVOKED", ...signing, revocation });
    throw createError(403, "You no longer have access to this deployment.", { errorCode: ACCESS_REVOKED_ERROR_CODE });
  }

  async #revocationOf({ userId, walletId, dseq }: MemberSigning): Promise<AccessRevocation | undefined> {
    if (walletId === undefined) return undefined;

    const wallet = await this.userWalletRepository.unscoped("member-access-validation").withReservationWallets().findById(walletId);

    if (!wallet) return "wallet_gone";
    if (wallet.userId !== null) return wallet.userId === userId ? undefined : "wallet_of_another_user";

    const user = await this.userRepository.findById(userId);

    if (!user) return "user_gone";

    const context = wallet.organizationId ? await this.#contextIn(user, wallet.organizationId) : undefined;

    if (!context) return "not_a_member";

    return await this.#revocationWithin(context, user, wallet, dseq);
  }

  async #contextIn(user: UserOutput, organizationId: string): Promise<OrganizationContext | undefined> {
    try {
      return await this.organizationContextResolver.resolveBoundTo(user, organizationId);
    } catch (error) {
      if (isHttpError(error) && [ORGANIZATION_FORBIDDEN_ERROR_CODE, ACCOUNT_TERMINATED_ERROR_CODE].includes(error.errorCode)) return undefined;

      throw error;
    }
  }

  /** Runs in a context of its own, so the member's organization and ability reach the request's checks without replacing the job's. */
  async #revocationWithin(context: OrganizationContext, user: UserOutput, wallet: UserWalletOutput, dseq: string): Promise<AccessRevocation | undefined> {
    return await this.executionContextService.runWithContext(async () => {
      this.executionContextService.set("CURRENT_USER", user);
      this.executionContextService.set("ORGANIZATION_CONTEXT", context);
      const ability = this.abilityService.getAbilityFor("REGULAR_USER", user);
      this.executionContextService.set("ABILITY", ability);

      if (!ability.can("sign", subject("UserWallet", { ...wallet }))) return "cannot_sign";
      if (!(await this.managedSignerService.isDeploymentInProjectScope(wallet, dseq, "update"))) return "outside_project_scope";

      return undefined;
    });
  }
}
