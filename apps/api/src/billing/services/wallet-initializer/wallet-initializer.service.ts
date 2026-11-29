import assert from "http-assert";
import { singleton } from "tsyringe";

import { ReferralService } from "@src/affiliate/services/referral/referral.service";
import { TrialStarted } from "@src/billing/events/trial-started";
import {
  isWalletInitialized,
  type UserWalletOutput,
  type UserWalletPublicOutput,
  UserWalletRepository,
  type WalletInitialized
} from "@src/billing/repositories";
import { TrialActivationInstrumentationService } from "@src/billing/services/activate-trial/trial-activation-instrumentation.service";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { TrialEligibilityService } from "@src/billing/services/trial-eligibility/trial-eligibility.service";
import { type TrialGrantClaim, TrialGrantClaimService } from "@src/billing/services/trial-grant-claim/trial-grant-claim.service";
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

type ClaimedTrialGrant = { claim: TrialGrantClaim; deploymentLimit: number | undefined };

type TrialLimits = Awaited<ReturnType<ManagedUserWalletService["createAndAuthorizeTrialSpending"]>>["limits"];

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
    private readonly trialEligibilityService: TrialEligibilityService,
    private readonly trialGrantClaimService: TrialGrantClaimService
  ) {}

  /** Grants the trial to the user's own wallet whatever organization is active, and sets `activatedAt` only once the grants land since the spend gate reads it as ready. */
  async initializeAndGrantTrialLimits(userId: string): Promise<UserWalletPublicOutput> {
    const user = await this.userRepository.findById(userId);
    assert(user, 404, "User Not Found");
    assert(user.emailVerified, 400, "Email not verified");
    await this.trialEligibilityService.assertNoDuplicateFingerprint(user);

    const userWallet = await this.ensureWallet(userId);
    if (userWallet.activatedAt) return this.#toPublic({ ...userWallet, userId });

    await this.trialEligibilityService.assertEmailDomainNotBlocked(user);
    await this.accountStatusGuard.assertMaySpend(user);
    await this.trialEligibilityService.assertNotHeld(user);

    const claimed = await this.txService.transaction(async () => await this.#claimTrialGrant(userWallet, user));
    if ("settledWallet" in claimed) return this.#toPublic({ ...claimed.settledWallet, userId, address: userWallet.address });

    const limits = await this.#grantClaimedTrial(userWallet, claimed);
    const activatedWallet = await this.#activateOrReleaseClaim(userWallet, user, claimed, limits);
    const isReferral = claimed.deploymentLimit !== undefined;

    await this.domainEvents.publish(new TrialStarted({ userId }));
    this.trialActivationInstrumentation.recordActivated(userId, Date.now() - new Date(activatedWallet.createdAt).getTime(), {
      isReferral,
      trialCreditsUsd: activatedWallet.deploymentAllowance / MICRO_DENOM_PER_UNIT
    });

    return this.#toPublic({ ...activatedWallet, userId, address: userWallet.address });
  }

  /** Holds the wallet row only until the claim is saved, so an activation running alongside for the same user finds the wallet claimed or activated and grants nothing. */
  async #claimTrialGrant(userWallet: WalletInitialized, user: UserOutput): Promise<{ settledWallet: UserWalletOutput } | ClaimedTrialGrant> {
    const wallets = this.userWalletRepository.unscoped("wallet-provisioning");
    const lockedWallet = await wallets.findOneByAndLock({ id: userWallet.id }, { strength: "no key update" });

    assert(lockedWallet, 404, "UserWallet Not Found");
    if (lockedWallet.activatedAt) return { settledWallet: lockedWallet };

    this.trialGrantClaimService.assertNoGrantInFlight(lockedWallet);

    const lockReason = await this.#findLockReasonOf(user);
    if (lockReason) return { settledWallet: await wallets.activateLockedForAbuse(userWallet.id, lockReason) };

    const deploymentLimit = await this.referralService.getTrialDeploymentLimit(user.id);

    return { claim: await this.trialGrantClaimService.claim(lockedWallet), deploymentLimit };
  }

  /** Sent outside any transaction, so the signer's latency holds neither a database connection nor the wallet row. */
  async #grantClaimedTrial(userWallet: WalletInitialized, { claim, deploymentLimit }: ClaimedTrialGrant): Promise<TrialLimits> {
    try {
      const chainWallet = await this.walletManager.createAndAuthorizeTrialSpending(this.managedSignerService, { addressIndex: userWallet.id, deploymentLimit });

      return chainWallet.limits;
    } catch (error) {
      await this.trialGrantClaimService.releaseAfterFailedGrant(claim, error);
      throw error;
    }
  }

  /** The grants have landed by now, so a failure to save them frees the wallet for a retry that grants the same limits again. */
  async #activateOrReleaseClaim(userWallet: WalletInitialized, user: UserOutput, claimed: ClaimedTrialGrant, limits: TrialLimits): Promise<UserWalletOutput> {
    try {
      return await this.txService.transaction(async () => await this.#activateClaimedWallet(userWallet, user, claimed, limits));
    } catch (error) {
      await this.trialGrantClaimService.release(claimed.claim);
      throw error;
    }
  }

  async #activateClaimedWallet(
    userWallet: WalletInitialized,
    user: UserOutput,
    { claim, deploymentLimit }: ClaimedTrialGrant,
    limits: TrialLimits
  ): Promise<UserWalletOutput> {
    const wallets = this.userWalletRepository.unscoped("wallet-provisioning");
    const lockedWallet = await wallets.findOneByAndLock({ id: userWallet.id }, { strength: "no key update" });

    assert(lockedWallet, 404, "UserWallet Not Found");
    this.trialGrantClaimService.assertHeld(lockedWallet, claim);

    if (deploymentLimit !== undefined) {
      await this.referralService.recordTrialGranted(user.id, deploymentLimit);
    }

    return await wallets.updateById(
      userWallet.id,
      {
        deploymentAllowance: limits.deployment,
        feeAllowance: limits.fees,
        activatedAt: new Date(),
        trialGrantClaimedAt: null
      },
      { returning: true }
    );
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

  /** The address is derived from the row id and written outside the active organization, which is not the new wallet's when a team is being created. */
  async #withDerivedAddress(wallet: UserWalletOutput): Promise<WalletInitialized> {
    if (isWalletInitialized(wallet)) return wallet;

    const { address } = await this.walletManager.createWallet({ addressIndex: wallet.id });
    await this.userWalletRepository.unscoped("wallet-provisioning").updateById(wallet.id, { address });
    return { ...wallet, address };
  }
}
