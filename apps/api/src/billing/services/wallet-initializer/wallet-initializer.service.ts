import assert from "http-assert";
import { singleton } from "tsyringe";

import { ReferralService } from "@src/affiliate/services/referral/referral.service";
import { TrialStarted } from "@src/billing/events/trial-started";
import {
  isWalletInitialized,
  type ReservationOutput,
  type UserWalletOutput,
  type UserWalletPublicOutput,
  UserWalletRepository,
  type WalletInitialized
} from "@src/billing/repositories";
import { TrialActivationInstrumentationService } from "@src/billing/services/activate-trial/trial-activation-instrumentation.service";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { TrialEligibilityService } from "@src/billing/services/trial-eligibility/trial-eligibility.service";
import { TrialValidationService } from "@src/billing/services/trial-validation/trial-validation.service";
import { DomainEventsService } from "@src/core/services/domain-events/domain-events.service";
import { TxService } from "@src/core/services/tx/tx.service";
import type { OrganizationOutput } from "@src/organization/repositories/organization/organization.repository";
import { UserOutput, UserRepository } from "@src/user/repositories";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import { DELETED_TRIAL_ACCOUNT_LOCK_REASON } from "@src/workload-abuse/lib/abuse-lock-reason/abuse-lock-reason";
import { DeletedAccountAbuseLockService } from "@src/workload-abuse/services/deleted-account-abuse-lock/deleted-account-abuse-lock.service";
import { DeletedTrialAccountService } from "@src/workload-abuse/services/deleted-trial-account/deleted-trial-account.service";
import { ManagedUserWalletService } from "../managed-user-wallet/managed-user-wallet.service";

const MICRO_DENOM_PER_UNIT = 1_000_000;

@singleton()
export class WalletInitializerService {
  constructor(
    private readonly walletManager: ManagedUserWalletService,
    private readonly managedSignerService: ManagedSignerService,
    private readonly userWalletRepository: UserWalletRepository,
    private readonly domainEvents: DomainEventsService,
    private readonly userRepository: UserRepository,
    private readonly trialActivationInstrumentation: TrialActivationInstrumentationService,
    private readonly trialValidationService: TrialValidationService,
    private readonly deletedAccountAbuseLockService: DeletedAccountAbuseLockService,
    private readonly deletedTrialAccountService: DeletedTrialAccountService,
    private readonly txService: TxService,
    private readonly accountStatusGuard: AccountStatusGuard,
    private readonly referralService: ReferralService,
    private readonly trialEligibilityService: TrialEligibilityService
  ) {}

  /** Grants the trial to the user's own wallet whatever organization is active, and sets `activatedAt` only once the grants land since the spend gate reads it as ready. */
  async initializeAndGrantTrialLimits(userId: string): Promise<UserWalletPublicOutput> {
    const user = await this.userRepository.findById(userId);
    assert(user, 404, "User Not Found");
    assert(user.emailVerified, 400, "Email not verified");
    if (!(await this.#hasActivatedWallet(userId))) await this.trialEligibilityService.assertNoDuplicateFingerprint(user);

    const userWallet = await this.ensureWallet(userId);
    if (userWallet.activatedAt) return await this.#forgetRefusedTrialOf(user, userWallet);

    await this.trialEligibilityService.assertEmailDomainNotBlocked(user);
    await this.accountStatusGuard.assertMaySpend(user);
    await this.trialEligibilityService.assertNotHeld(user);

    const activation = await this.txService.transaction(async () => await this.#grantTrialLimitsOnce(userWallet, user));
    await this.trialEligibilityService.forgetRefusal(user.id);
    const activatedWallet = this.#toPublic({ ...activation.wallet, userId, address: userWallet.address });
    if (!activation.isNew) return activatedWallet;

    await this.domainEvents.publish(new TrialStarted({ userId }));
    this.trialActivationInstrumentation.recordActivated(userId, Date.now() - new Date(activation.wallet.createdAt).getTime(), {
      isReferral: activation.isReferral,
      trialCreditsUsd: activation.wallet.deploymentAllowance / MICRO_DENOM_PER_UNIT
    });

    return activatedWallet;
  }

  /** Read without creating the wallet, so an activated account is never refused over its fingerprint and a refused one still gets no wallet from the check. */
  async #hasActivatedWallet(userId: string): Promise<boolean> {
    const wallet = await this.userWalletRepository.unscoped("wallet-provisioning").findOneByUserId(userId);

    return !!wallet?.activatedAt;
  }

  /** A refusal written while the activation was still committing outlives it, so it is dropped the next time the activated wallet is seen. */
  async #forgetRefusedTrialOf(user: UserOutput, activatedWallet: WalletInitialized): Promise<UserWalletPublicOutput> {
    if (user.trialUnavailableAt) await this.trialEligibilityService.forgetRefusal(user.id);

    return this.#toPublic({ ...activatedWallet, userId: user.id });
  }

  /** Holds the wallet row until the grant is saved, so an activation running alongside for the same user finds it activated and grants nothing. */
  async #grantTrialLimitsOnce(
    userWallet: WalletInitialized,
    user: UserOutput
  ): Promise<{ wallet: UserWalletOutput; isNew: false } | { wallet: UserWalletOutput; isNew: true; isReferral: boolean }> {
    const wallets = this.userWalletRepository.unscoped("wallet-provisioning");
    const lockedWallet = await wallets.findOneByAndLock({ id: userWallet.id }, { strength: "no key update" });

    assert(lockedWallet, 404, "UserWallet Not Found");
    if (lockedWallet.activatedAt) return { wallet: lockedWallet, isNew: false };

    const lockReason = await this.#findLockReasonOf(user);
    if (lockReason) return { wallet: await wallets.activateLockedForAbuse(userWallet.id, lockReason), isNew: false };

    const deploymentLimit = await this.referralService.getTrialDeploymentLimit(user.id);
    const chainWallet = await this.walletManager.createAndAuthorizeTrialSpending(this.managedSignerService, { addressIndex: userWallet.id, deploymentLimit });

    if (deploymentLimit !== undefined) {
      await this.referralService.recordTrialGranted(user.id, deploymentLimit);
    }

    const activatedWallet = await wallets.updateById(
      userWallet.id,
      {
        deploymentAllowance: chainWallet.limits.deployment,
        feeAllowance: chainWallet.limits.fees,
        activatedAt: new Date()
      },
      { returning: true }
    );

    return { wallet: activatedWallet, isNew: true, isReferral: deploymentLimit !== undefined };
  }

  async #findLockReasonOf(user: UserOutput): Promise<string | undefined> {
    const deletedAccountLockReason = await this.deletedAccountAbuseLockService.findLockReasonOf(user);
    if (deletedAccountLockReason) return deletedAccountLockReason;

    return (await this.deletedTrialAccountService.refusesTrialOf(user)) ? DELETED_TRIAL_ACCOUNT_LOCK_REASON : undefined;
  }

  #toPublic(wallet: WalletInitialized & { userId: string }): UserWalletPublicOutput {
    return this.userWalletRepository.toPublic(wallet, this.trialValidationService.getTrialWindow(wallet));
  }

  /**
   * Idempotently guarantees the user has a wallet row with a derived address.
   * Address derivation is pure (no chain transaction), so this is safe to run on every registration.
   * Concurrent calls may both derive the address, but derivation is deterministic per wallet id,
   * so the two updates write the same value and the operation stays idempotent.
   */
  async ensureWallet(userId: string): Promise<WalletInitialized> {
    const { wallet } = await this.userWalletRepository.getOrCreate({ userId });

    return await this.#withDerivedAddress(wallet);
  }

  /** Idempotent like {@link ensureWallet}: a team organization's wallet starts without a trial, ready to fund as soon as the organization exists. */
  async ensureTeamWallet(organization: Pick<OrganizationOutput, "id" | "type">, createdByUserId: string | null): Promise<WalletInitialized> {
    if (organization.type !== "team") {
      throw new Error(`Organization ${organization.id} is not a team organization; a personal organization uses its owner's wallet`);
    }

    const { wallet } = await this.userWalletRepository.getOrCreateForOrganization({ organizationId: organization.id, createdByUserId });

    return await this.#withDerivedAddress(wallet);
  }

  /** Idempotent like {@link ensureTeamWallet}, and only derives the address: the reservation's wallet gets no grant until it is funded on purpose. */
  async ensureReservationWallet(reservation: Pick<ReservationOutput, "id" | "organizationId">): Promise<WalletInitialized> {
    const { wallet } = await this.userWalletRepository.getOrCreateForReservation({ reservationId: reservation.id, organizationId: reservation.organizationId });

    return await this.#withDerivedAddress(wallet);
  }

  /** The spend gate reads `activatedAt` as ready, so a reservation's wallet is activated once its month's grant and fee allowance are on the chain. */
  async activateReservationWallet(walletId: UserWalletOutput["id"]): Promise<void> {
    await this.userWalletRepository.unscoped("wallet-provisioning").withReservationWallets().claimActivation(walletId, { endTrial: false });
  }

  /** The address is derived from the row id and written outside the active organization, which is not the new wallet's when a team is being created. */
  async #withDerivedAddress(wallet: UserWalletOutput): Promise<WalletInitialized> {
    if (isWalletInitialized(wallet)) return wallet;

    const { address } = await this.walletManager.createWallet({ addressIndex: wallet.id });
    await this.userWalletRepository.unscoped("wallet-provisioning").withReservationWallets().updateById(wallet.id, { address });
    return { ...wallet, address };
  }
}
