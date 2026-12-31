import { Registry } from "@cosmjs/proto-signing";
import { faker } from "@faker-js/faker";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import type { MockProxy } from "vitest-mock-extended";
import { mock } from "vitest-mock-extended";

import { ReferralService } from "@src/affiliate/services/referral/referral.service";
import { AuthService } from "@src/auth/services/auth.service";
import { TrialStarted } from "@src/billing/events/trial-started";
import { TYPE_REGISTRY } from "@src/billing/providers/type-registry.provider";
import type { UserWalletOutput } from "@src/billing/repositories";
import { TRIAL_BLOCKED_DOMAIN_MESSAGE, TRIAL_UNAVAILABLE_MESSAGE } from "@src/billing/services/trial-eligibility/trial-eligibility.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { DomainEventsService } from "@src/core/services/domain-events/domain-events.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { ProviderJwtTokenService } from "@src/provider/services/provider-jwt-token/provider-jwt-token.service";
import type { UserOutput } from "@src/user/repositories";
import { UserRepository } from "@src/user/repositories";
import { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import { DELETED_TRIAL_ACCOUNT_LOCK_REASON } from "@src/workload-abuse/lib/abuse-lock-reason/abuse-lock-reason";
import { BlockedEmailDomainService } from "@src/workload-abuse/services/blocked-email-domain/blocked-email-domain.service";
import { DeletedAccountAbuseLockService } from "@src/workload-abuse/services/deleted-account-abuse-lock/deleted-account-abuse-lock.service";
import { DeletedTrialAccountService } from "@src/workload-abuse/services/deleted-trial-account/deleted-trial-account.service";
import { TrialSignupHoldService } from "@src/workload-abuse/services/trial-signup-hold/trial-signup-hold.service";
import { UserWalletRepository } from "../../repositories/user-wallet/user-wallet.repository";
import { TrialActivationInstrumentationService } from "../activate-trial/trial-activation-instrumentation.service";
import { ManagedSignerService } from "../managed-signer/managed-signer.service";
import { ManagedUserWalletService } from "../managed-user-wallet/managed-user-wallet.service";
import { StripeService } from "../stripe/stripe.service";
import { TrialValidationService } from "../trial-validation/trial-validation.service";
import { WalletInitializerService } from "./wallet-initializer.service";

import { createChainWallet } from "@test/seeders/chain-wallet.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createOrganizationWallet, createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(WalletInitializerService.name, () => {
  describe("initializeAndGrantTrialLimits", () => {
    it("throws 400 when email is not verified", async () => {
      const user = createUser({ emailVerified: false });
      const di = setup({ user });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toThrow(/email not verified/i);
    });

    it("throws 400 on duplicate fingerprint in production", async () => {
      const user = createUser({ emailVerified: true, stripeCustomerId: faker.string.uuid(), lastFingerprint: "fp" });
      const di = setup({ user, isProduction: true, hasDuplicateFingerprint: true });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toThrow(/Unable to start trial/i);
    });

    it("decides the duplicate fingerprint check for the user whose trial is starting", async () => {
      const user = createUser({ emailVerified: true, lastFingerprint: "fp" });
      const di = setup({ user, isProduction: true, hasDuplicateFingerprint: true });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toThrow(/Unable to start trial/i);
      expect(di.resolve(FeatureFlagsService).isEnabledForSubject).toHaveBeenCalledWith(FeatureFlags.TRIAL_FINGERPRINT_CHECK, user.id);
    });

    it("starts the trial despite a duplicate fingerprint when the check is off for the user", async () => {
      const user = createUser({ emailVerified: true, lastFingerprint: "fp" });
      const wallet = createUserWallet({ userId: user.id, activatedAt: null });
      const di = setup({
        user,
        isProduction: true,
        hasDuplicateFingerprint: true,
        isFingerprintCheckEnabled: false,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }),
        updateWalletById: vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }))
      });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(createChainWallet());

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(managedUserWalletService.createAndAuthorizeTrialSpending).toHaveBeenCalledWith(di.resolve(ManagedSignerService), { addressIndex: wallet.id });
    });

    it("throws 400 when the email domain is blocked", async () => {
      const user = createUser({ emailVerified: true });
      const di = setup({ user, isBlockedEmailDomain: true, getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: createUserWallet({ activatedAt: null }) }) });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toThrow(TRIAL_BLOCKED_DOMAIN_MESSAGE);
    });

    it("returns an already-activated wallet even when the email domain is blocked", async () => {
      const user = createUser({ emailVerified: true });
      const activatedWallet = createUserWallet({ userId: user.id, activatedAt: new Date() });
      const di = setup({ user, isBlockedEmailDomain: true, getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: activatedWallet, isNew: false }) });

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(result.address).toBe(activatedWallet.address);
    });

    it("refuses a held trial with the generic message and grants nothing", async () => {
      const user = createUser({ emailVerified: true });
      const updateWalletById = vi.fn();
      const di = setup({
        user,
        isTrialHeld: true,
        updateWalletById,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: createUserWallet({ userId: user.id, activatedAt: null }) })
      });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toMatchObject({
        status: 400,
        message: TRIAL_UNAVAILABLE_MESSAGE
      });
      expect(di.resolve(TrialSignupHoldService).isHeld).toHaveBeenCalledWith(user);
      expect(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
      expect(updateWalletById).not.toHaveBeenCalled();
      expect(di.resolve(DomainEventsService).publish).not.toHaveBeenCalled();
    });

    it.each([{ isTrialHeld: true }, { isBlockedEmailDomain: true }, { hasDuplicateFingerprint: true, isProduction: true }])(
      "remembers that the trial is unavailable for a user refused over %o, and keeps it remembered",
      async refusal => {
        const user = createUser({ emailVerified: true, lastFingerprint: faker.string.alphanumeric(32) });
        const di = setup({
          user,
          ...refusal,
          getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: createUserWallet({ userId: user.id, activatedAt: null }) })
        });

        await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toMatchObject({ status: 400 });

        expect(di.resolve(UserRepository).markTrialUnavailable).toHaveBeenCalledWith(user.id);
        expect(di.resolve(UserRepository).clearTrialUnavailable).not.toHaveBeenCalled();
      }
    );

    it("forgets a refused trial once the transaction that grants the trial is over", async () => {
      const user = createUser({ emailVerified: true, trialUnavailableAt: faker.date.recent() });
      const wallet = createUserWallet({ userId: user.id, activatedAt: null });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }));
      const di = setup({ user, getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }), updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(createChainWallet());
      const txService = di.resolve(TxService) as MockProxy<TxService>;
      const userRepository = di.resolve(UserRepository) as MockProxy<UserRepository>;
      let isInTransaction = false;
      txService.transaction.mockImplementation(async cb => {
        isInTransaction = true;
        const result = await cb();
        isInTransaction = false;
        return result;
      });
      const clearedInTransaction: boolean[] = [];
      userRepository.clearTrialUnavailable.mockImplementation(async () => {
        clearedInTransaction.push(isInTransaction);
      });

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(userRepository.clearTrialUnavailable).toHaveBeenCalledWith(user.id);
      expect(clearedInTransaction).toEqual([false]);
      expect(updateWalletById.mock.invocationCallOrder[0]).toBeLessThan(userRepository.clearTrialUnavailable.mock.invocationCallOrder[0]);
      expect(userRepository.markTrialUnavailable).not.toHaveBeenCalled();
    });

    it("keeps the wallet activated and announces the trial when the refused trial cannot be forgotten", async () => {
      const user = createUser({ emailVerified: true, trialUnavailableAt: faker.date.recent() });
      const wallet = createUserWallet({ userId: user.id, activatedAt: null });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }));
      const di = setup({ user, getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }), updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(createChainWallet());
      const userRepository = di.resolve(UserRepository) as MockProxy<UserRepository>;
      userRepository.clearTrialUnavailable.mockRejectedValue(new Error("canceling statement due to lock timeout"));

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(result).toMatchObject({ id: wallet.id, userId: user.id });
      expect(updateWalletById).toHaveBeenCalledWith(wallet.id, expect.objectContaining({ activatedAt: expect.any(Date) }), { returning: true });
      expect(di.resolve(DomainEventsService).publish).toHaveBeenCalledWith(new TrialStarted({ userId: user.id }));
    });

    it("forgets a refused trial of a user whose wallet is activated, without refusing them over a shared fingerprint", async () => {
      const user = createUser({ emailVerified: true, lastFingerprint: faker.string.alphanumeric(32), trialUnavailableAt: faker.date.recent() });
      const activatedWallet = createUserWallet({ userId: user.id, activatedAt: new Date() });
      const findWalletByUserId = vi.fn().mockResolvedValue(activatedWallet);
      const di = setup({
        user,
        isProduction: true,
        hasDuplicateFingerprint: true,
        findWalletByUserId,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: activatedWallet, isNew: false })
      });

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(findWalletByUserId).toHaveBeenCalledWith(user.id);
      expect(di.resolve(UserRepository).findTrialUsersByFingerprint).not.toHaveBeenCalled();
      expect(di.resolve(UserRepository).clearTrialUnavailable).toHaveBeenCalledWith(user.id);
      expect(result).toMatchObject({ id: activatedWallet.id, address: activatedWallet.address });
    });

    it("still refuses a shared fingerprint while the user's wallet is not activated", async () => {
      const user = createUser({ emailVerified: true, lastFingerprint: faker.string.alphanumeric(32) });
      const wallet = createUserWallet({ userId: user.id, activatedAt: null });
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet, isNew: false });
      const di = setup({ user, isProduction: true, hasDuplicateFingerprint: true, findWalletByUserId: vi.fn().mockResolvedValue(wallet), getOrCreateWallet });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toMatchObject({
        status: 400,
        message: TRIAL_UNAVAILABLE_MESSAGE
      });
      expect(getOrCreateWallet).not.toHaveBeenCalled();
    });

    it("returns an already-activated wallet without consulting the hold", async () => {
      const user = createUser({ emailVerified: true });
      const activatedWallet = createUserWallet({ userId: user.id, activatedAt: new Date() });
      const di = setup({ user, isTrialHeld: true, getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: activatedWallet, isNew: false }) });

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(result.address).toBe(activatedWallet.address);
      expect(di.resolve(TrialSignupHoldService).isHeld).not.toHaveBeenCalled();
      expect(di.resolve(UserRepository).clearTrialUnavailable).not.toHaveBeenCalled();
    });

    it("forgets a refused trial still remembered for a user whose wallet is already activated", async () => {
      const user = createUser({ emailVerified: true, trialUnavailableAt: faker.date.recent() });
      const activatedWallet = createUserWallet({ userId: user.id, activatedAt: new Date() });
      const di = setup({ user, getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: activatedWallet, isNew: false }) });

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(di.resolve(UserRepository).clearTrialUnavailable).toHaveBeenCalledTimes(1);
      expect(di.resolve(UserRepository).clearTrialUnavailable).toHaveBeenCalledWith(user.id);
      expect(result).toMatchObject({ id: activatedWallet.id, address: activatedWallet.address, userId: user.id });
      expect(di.resolve(TxService).transaction).not.toHaveBeenCalled();
    });

    it("does not activate a trial for a suspended user", async () => {
      const user = createUser({ emailVerified: true, accountStatus: "suspended" });
      const updateWalletById = vi.fn();
      const di = setup({
        user,
        updateWalletById,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: createUserWallet({ userId: user.id, activatedAt: null }) })
      });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toMatchObject({
        status: 403,
        errorCode: "account_suspended"
      });
      expect(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
      expect(updateWalletById).not.toHaveBeenCalled();
      expect(di.resolve(DomainEventsService).publish).not.toHaveBeenCalled();
    });

    it("returns an already-activated wallet of a suspended user without refusing", async () => {
      const user = createUser({ emailVerified: true, accountStatus: "suspended" });
      const activatedWallet = createUserWallet({ userId: user.id, activatedAt: new Date() });
      const di = setup({ user, getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: activatedWallet, isNew: false }) });

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(result.address).toBe(activatedWallet.address);
    });

    it("derives and saves the address when the wallet is missing one", async () => {
      const userId = "test-user-id";
      const orphanWallet = createUserWallet({ userId, address: null as unknown as string, activatedAt: null });
      const derivedAddress = "akash1derived";
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet: orphanWallet, isNew: true });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...orphanWallet, ...patch }));

      const di = setup({ getOrCreateWallet, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createWallet.mockResolvedValue({ address: derivedAddress });
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(createChainWallet({ address: derivedAddress }));

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId);

      expect(managedUserWalletService.createWallet).toHaveBeenCalledWith({ addressIndex: orphanWallet.id });
      expect(updateWalletById).toHaveBeenCalledWith(orphanWallet.id, { address: derivedAddress });
    });

    it("returns the current state without chain calls when the wallet is already activated", async () => {
      const userId = "test-user-id";
      const activatedWallet = createUserWallet({ userId, activatedAt: new Date() });
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet: activatedWallet, isNew: false });

      const di = setup({ getOrCreateWallet });
      const managedUserWalletService = di.resolve(ManagedUserWalletService);

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId);

      expect(result.address).toBe(activatedWallet.address);
      expect(managedUserWalletService.createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
      expect(di.resolve(DomainEventsService).publish).not.toHaveBeenCalled();
    });

    it("authorizes trial spending and saves the granted allowances with an activation timestamp", async () => {
      const userId = "test-user-id";
      const wallet = createUserWallet({ userId, activatedAt: null });
      const chainWallet = createChainWallet();
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet, isNew: false });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }));

      const di = setup({ getOrCreateWallet, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(chainWallet);

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId);

      expect(managedUserWalletService.createAndAuthorizeTrialSpending).toHaveBeenCalledWith(di.resolve(ManagedSignerService), { addressIndex: wallet.id });
      expect(updateWalletById).toHaveBeenCalledWith(
        wallet.id,
        {
          deploymentAllowance: chainWallet.limits.deployment,
          feeAllowance: chainWallet.limits.fees,
          activatedAt: expect.any(Date)
        },
        { returning: true }
      );
    });

    it("throws and leaves the wallet unactivated when authorization fails", async () => {
      const userId = "test-user-id";
      const wallet = createUserWallet({ userId, activatedAt: null });
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet, isNew: false });
      const updateWalletById = vi.fn();

      const di = setup({ getOrCreateWallet, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockRejectedValue(new Error("Failed to authorize trial"));

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId)).rejects.toThrow("Failed to authorize trial");

      expect(updateWalletById).not.toHaveBeenCalled();
      expect(di.resolve(DomainEventsService).publish).not.toHaveBeenCalled();
    });

    it(`publishes "TrialStarted" event on successful activation`, async () => {
      const userId = "test-user-id";
      const wallet = createUserWallet({ userId, activatedAt: null });
      const chainWallet = createChainWallet();
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet, isNew: false });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }));

      const di = setup({ userId, getOrCreateWallet, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(chainWallet);

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId);

      expect(di.resolve(DomainEventsService).publish).toHaveBeenCalledWith(new TrialStarted({ userId }));
    });

    it("locks the user's wallet outside the active organization's scope before granting the trial", async () => {
      const userId = "test-user-id";
      const wallet = createUserWallet({ userId, activatedAt: null });
      const findWalletAndLock = vi.fn().mockResolvedValue(wallet);
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }));

      const di = setup({ userId, getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }), findWalletAndLock, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(createChainWallet());

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId);

      expect(di.resolve(UserWalletRepository).unscoped).toHaveBeenCalledWith("wallet-provisioning");
      expect(findWalletAndLock).toHaveBeenCalledWith({ id: wallet.id }, { strength: "no key update" });
      expect(findWalletAndLock.mock.invocationCallOrder[0]).toBeLessThan(managedUserWalletService.createAndAuthorizeTrialSpending.mock.invocationCallOrder[0]);
      expect(di.resolve(TxService).transaction).toHaveBeenCalledTimes(1);
    });

    it("answers 404 and grants nothing when the wallet is gone by the time it is locked", async () => {
      const userId = "test-user-id";
      const wallet = createUserWallet({ userId, activatedAt: null });
      const updateWalletById = vi.fn();

      const di = setup({
        userId,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }),
        findWalletAndLock: vi.fn().mockResolvedValue(undefined),
        updateWalletById
      });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId)).rejects.toMatchObject({
        status: 404,
        message: "UserWallet Not Found"
      });
      expect(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
      expect(updateWalletById).not.toHaveBeenCalled();
      expect(di.resolve(DomainEventsService).publish).not.toHaveBeenCalled();
    });

    it("grants nothing and announces nothing when an activation running alongside activated the wallet first", async () => {
      const userId = "test-user-id";
      const wallet = createUserWallet({ userId, activatedAt: null });
      const activatedWallet = { ...wallet, activatedAt: new Date(), deploymentAllowance: 5_000_000, isTrialing: true };
      const updateWalletById = vi.fn();

      const di = setup({
        userId,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }),
        findWalletAndLock: vi.fn().mockResolvedValue(activatedWallet),
        updateWalletById
      });

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId);

      expect(result).toMatchObject({ id: wallet.id, address: wallet.address, creditAmount: activatedWallet.creditAmount, isTrialing: true });
      expect(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
      expect(updateWalletById).not.toHaveBeenCalled();
      expect(di.resolve(DomainEventsService).publish).not.toHaveBeenCalled();
      expect(di.resolve(TrialActivationInstrumentationService).recordActivated).not.toHaveBeenCalled();
    });

    it("activates the wallet locked for abuse instead of granting a trial when a deleted account's lock matches the user", async () => {
      const user = createUser({ emailVerified: true });
      const wallet = createUserWallet({ userId: user.id, activatedAt: null });
      const activateLockedForAbuse = vi.fn(async (_id: number, reason: string) => ({
        ...wallet,
        isTrialing: false,
        activatedAt: new Date(),
        abuseLockedAt: new Date(),
        abuseLockedReason: reason
      }));
      const updateWalletById = vi.fn();
      const di = setup({
        user,
        deletedAccountLockReason: "workload_abuse",
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }),
        activateLockedForAbuse,
        updateWalletById
      });

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(di.resolve(DeletedAccountAbuseLockService).findLockReasonOf).toHaveBeenCalledWith(user);
      expect(activateLockedForAbuse).toHaveBeenCalledWith(wallet.id, "workload_abuse");
      expect(di.resolve(UserRepository).clearTrialUnavailable).toHaveBeenCalledWith(user.id);
      expect(result).toMatchObject({ id: wallet.id, address: wallet.address, isTrialing: false });
      expect(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
      expect(updateWalletById).not.toHaveBeenCalled();
      expect(di.resolve(DomainEventsService).publish).not.toHaveBeenCalled();
      expect(di.resolve(TrialActivationInstrumentationService).recordActivated).not.toHaveBeenCalled();
    });

    it("activates the wallet without a trial when a deleted trial account stands against the user", async () => {
      const user = createUser({ emailVerified: true });
      const wallet = createUserWallet({ userId: user.id, activatedAt: null });
      const activateLockedForAbuse = vi.fn(async (_id: number, reason: string) => ({
        ...wallet,
        isTrialing: false,
        activatedAt: new Date(),
        abuseLockedAt: new Date(),
        abuseLockedReason: reason
      }));
      const updateWalletById = vi.fn();
      const di = setup({
        user,
        isRefusedAfterDeletion: true,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }),
        activateLockedForAbuse,
        updateWalletById
      });

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(di.resolve(DeletedTrialAccountService).refusesTrialOf).toHaveBeenCalledWith(user);
      expect(activateLockedForAbuse).toHaveBeenCalledWith(wallet.id, DELETED_TRIAL_ACCOUNT_LOCK_REASON);
      expect(result).toMatchObject({ id: wallet.id, address: wallet.address, isTrialing: false });
      expect(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
      expect(updateWalletById).not.toHaveBeenCalled();
      expect(di.resolve(DomainEventsService).publish).not.toHaveBeenCalled();
      expect(di.resolve(TrialActivationInstrumentationService).recordActivated).not.toHaveBeenCalled();
    });

    it("keeps a deleted account's lock ahead of the deleted trial account check", async () => {
      const user = createUser({ emailVerified: true });
      const wallet = createUserWallet({ userId: user.id, activatedAt: null });
      const activateLockedForAbuse = vi.fn(async (_id: number, reason: string) => ({ ...wallet, isTrialing: false, abuseLockedReason: reason }));
      const di = setup({
        user,
        deletedAccountLockReason: "workload_abuse",
        isRefusedAfterDeletion: true,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }),
        activateLockedForAbuse
      });

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(activateLockedForAbuse).toHaveBeenCalledWith(wallet.id, "workload_abuse");
      expect(di.resolve(DeletedTrialAccountService).refusesTrialOf).not.toHaveBeenCalled();
    });

    it("leaves an already activated wallet out of the deleted trial account check", async () => {
      const user = createUser({ emailVerified: true });
      const wallet = createUserWallet({ userId: user.id, activatedAt: new Date() });
      const di = setup({ user, isRefusedAfterDeletion: true, getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }) });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).resolves.toMatchObject({ id: wallet.id });

      expect(di.resolve(DeletedTrialAccountService).refusesTrialOf).not.toHaveBeenCalled();
    });

    it("looks for a deleted account's lock and a deleted trial account only once the wallet row is held", async () => {
      const user = createUser({ emailVerified: true });
      const wallet = createUserWallet({ userId: user.id, activatedAt: null });
      const findWalletAndLock = vi.fn().mockResolvedValue(wallet);
      const di = setup({
        user,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }),
        findWalletAndLock,
        updateWalletById: vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }))
      });
      vi.mocked(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).mockResolvedValue(createChainWallet());

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      const findLockReasonOf = vi.mocked(di.resolve(DeletedAccountAbuseLockService).findLockReasonOf);
      const refusesTrialOf = vi.mocked(di.resolve(DeletedTrialAccountService).refusesTrialOf);
      expect(findWalletAndLock.mock.invocationCallOrder[0]).toBeLessThan(findLockReasonOf.mock.invocationCallOrder[0]);
      expect(findLockReasonOf.mock.invocationCallOrder[0]).toBeLessThan(refusesTrialOf.mock.invocationCallOrder[0]);
      expect(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).toHaveBeenCalled();
    });

    it("records activation instrumentation on successful activation", async () => {
      const userId = "test-user-id";
      const wallet = createUserWallet({ userId, createdAt: new Date(Date.now() - 5_000), activatedAt: null });
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet, isNew: false });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }));
      const chainWallet = createChainWallet({ limits: { deployment: 20_000_000, fees: 100_000 } });

      const di = setup({ userId, getOrCreateWallet, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(chainWallet);

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId);

      const recordActivated = vi.mocked(di.resolve(TrialActivationInstrumentationService).recordActivated);
      const [, latencyMs, trial] = recordActivated.mock.calls[0];
      expect(latencyMs).toBeGreaterThanOrEqual(0);
      expect(latencyMs).toBeLessThan(60_000);
      expect(trial).toEqual({ isReferral: false, trialCreditsUsd: 20 });
    });

    it("grants the referral trial deployment limit and records it when the user was referred", async () => {
      const userId = "test-user-id";
      const wallet = createUserWallet({ userId, activatedAt: null });
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet, isNew: false });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }));
      const chainWallet = createChainWallet({ limits: { deployment: 5_000_000, fees: 100_000 } });

      const di = setup({ userId, getOrCreateWallet, updateWalletById, referralTrialDeploymentLimit: 5_000_000 });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(chainWallet);

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId);

      expect(managedUserWalletService.createAndAuthorizeTrialSpending).toHaveBeenCalledWith(di.resolve(ManagedSignerService), {
        addressIndex: wallet.id,
        deploymentLimit: 5_000_000
      });
      expect(di.resolve(ReferralService).recordTrialGranted).toHaveBeenCalledWith(userId, 5_000_000);
      expect(di.resolve(TrialActivationInstrumentationService).recordActivated).toHaveBeenCalledWith(userId, expect.any(Number), {
        isReferral: true,
        trialCreditsUsd: 5
      });

      const recordTrialGrantedOrder = vi.mocked(di.resolve(ReferralService).recordTrialGranted).mock.invocationCallOrder[0];
      const updateWalletByIdOrder = vi.mocked(updateWalletById).mock.invocationCallOrder[0];
      expect(recordTrialGrantedOrder).toBeLessThan(updateWalletByIdOrder);
    });

    it("leaves the wallet unactivated and propagates the error when recording the referral trial fails", async () => {
      const userId = "test-user-id";
      const wallet = createUserWallet({ userId, activatedAt: null });
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet, isNew: false });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }));
      const chainWallet = createChainWallet({ limits: { deployment: 5_000_000, fees: 100_000 } });

      const di = setup({ userId, getOrCreateWallet, updateWalletById, referralTrialDeploymentLimit: 5_000_000 });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(chainWallet);
      vi.mocked(di.resolve(ReferralService).recordTrialGranted).mockRejectedValue(new Error("referral record failed"));

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId)).rejects.toThrow("referral record failed");

      expect(updateWalletById).not.toHaveBeenCalled();
      expect(di.resolve(DomainEventsService).publish).not.toHaveBeenCalled();
      expect(di.resolve(TrialActivationInstrumentationService).recordActivated).not.toHaveBeenCalled();
    });

    it("grants the standard trial deployment limit and records nothing when the user was not referred", async () => {
      const userId = "test-user-id";
      const wallet = createUserWallet({ userId, activatedAt: null });
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet, isNew: false });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...wallet, ...patch }));

      const di = setup({ userId, getOrCreateWallet, updateWalletById, referralTrialDeploymentLimit: undefined });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createAndAuthorizeTrialSpending.mockResolvedValue(createChainWallet());

      await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(userId);

      expect(managedUserWalletService.createAndAuthorizeTrialSpending).toHaveBeenCalledWith(di.resolve(ManagedSignerService), {
        addressIndex: wallet.id,
        deploymentLimit: undefined
      });
      expect(di.resolve(ReferralService).recordTrialGranted).not.toHaveBeenCalled();
    });

    it("still enforces the fingerprint check for a referred user", async () => {
      const user = createUser({ emailVerified: true, stripeCustomerId: faker.string.uuid(), lastFingerprint: "fp" });
      const di = setup({ user, isProduction: true, hasDuplicateFingerprint: true, referralTrialDeploymentLimit: 5_000_000 });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toThrow(/Unable to start trial/i);
    });

    it("still enforces the blocked email domain check for a referred user", async () => {
      const user = createUser({ emailVerified: true });
      const di = setup({
        user,
        isBlockedEmailDomain: true,
        referralTrialDeploymentLimit: 5_000_000,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: createUserWallet({ activatedAt: null }) })
      });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toThrow(TRIAL_BLOCKED_DOMAIN_MESSAGE);
    });

    it("refuses a held trial of a referred user and records no referral trial", async () => {
      const user = createUser({ emailVerified: true });
      const di = setup({
        user,
        isTrialHeld: true,
        referralTrialDeploymentLimit: 5_000_000,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: createUserWallet({ userId: user.id, activatedAt: null }) })
      });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toMatchObject({
        status: 400,
        message: TRIAL_UNAVAILABLE_MESSAGE
      });
      expect(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
      expect(di.resolve(ReferralService).recordTrialGranted).not.toHaveBeenCalled();
    });

    it("does not activate a trial for a suspended referred user", async () => {
      const user = createUser({ emailVerified: true, accountStatus: "suspended" });
      const di = setup({
        user,
        referralTrialDeploymentLimit: 5_000_000,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet: createUserWallet({ userId: user.id, activatedAt: null }) })
      });

      await expect(di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id)).rejects.toMatchObject({
        status: 403,
        errorCode: "account_suspended"
      });
      expect(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
      expect(di.resolve(ReferralService).recordTrialGranted).not.toHaveBeenCalled();
    });

    it("activates a referred user's wallet locked like any other user's without granting or recording the referral trial", async () => {
      const user = createUser({ emailVerified: true });
      const wallet = createUserWallet({ userId: user.id, activatedAt: null });
      const activateLockedForAbuse = vi.fn(async (_id: number, reason: string) => ({
        ...wallet,
        isTrialing: false,
        activatedAt: new Date(),
        abuseLockedReason: reason
      }));
      const di = setup({
        user,
        isRefusedAfterDeletion: true,
        referralTrialDeploymentLimit: 5_000_000,
        getOrCreateWallet: vi.fn().mockResolvedValue({ wallet, isNew: false }),
        activateLockedForAbuse
      });

      const result = await di.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);

      expect(activateLockedForAbuse).toHaveBeenCalledWith(wallet.id, DELETED_TRIAL_ACCOUNT_LOCK_REASON);
      expect(result).toMatchObject({ id: wallet.id, isTrialing: false });
      expect(di.resolve(ReferralService).getTrialDeploymentLimit).not.toHaveBeenCalled();
      expect(di.resolve(ReferralService).recordTrialGranted).not.toHaveBeenCalled();
      expect(di.resolve(ManagedUserWalletService).createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
    });
  });

  describe("ensureWallet", () => {
    it("creates the wallet and saves a derived address when none exists", async () => {
      const userId = "test-user-id";
      const bareWallet = createUserWallet({ userId, address: null as unknown as string, activatedAt: null });
      const derivedAddress = "akash1derived";
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet: bareWallet, isNew: true });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...bareWallet, ...patch }));

      const di = setup({ getOrCreateWallet, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createWallet.mockResolvedValue({ address: derivedAddress });

      const result = await di.resolve(WalletInitializerService).ensureWallet(userId);

      expect(getOrCreateWallet).toHaveBeenCalledWith({ userId });
      expect(managedUserWalletService.createWallet).toHaveBeenCalledWith({ addressIndex: bareWallet.id });
      expect(updateWalletById).toHaveBeenCalledWith(bareWallet.id, { address: derivedAddress });
      expect(result.address).toBe(derivedAddress);
    });

    it("derives an address when the existing wallet has an empty-string address", async () => {
      const userId = "test-user-id";
      const emptyAddressWallet = createUserWallet({ userId, address: "" });
      const derivedAddress = "akash1derived";
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet: emptyAddressWallet, isNew: false });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...emptyAddressWallet, ...patch }));

      const di = setup({ getOrCreateWallet, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createWallet.mockResolvedValue({ address: derivedAddress });

      const result = await di.resolve(WalletInitializerService).ensureWallet(userId);

      expect(managedUserWalletService.createWallet).toHaveBeenCalledWith({ addressIndex: emptyAddressWallet.id });
      expect(updateWalletById).toHaveBeenCalledWith(emptyAddressWallet.id, { address: derivedAddress });
      expect(result.address).toBe(derivedAddress);
    });

    it("returns the existing wallet without deriving an address again", async () => {
      const userId = "test-user-id";
      const existingWallet = createUserWallet({ userId });
      const getOrCreateWallet = vi.fn().mockResolvedValue({ wallet: existingWallet, isNew: false });
      const updateWalletById = vi.fn();

      const di = setup({ getOrCreateWallet, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService);

      const result = await di.resolve(WalletInitializerService).ensureWallet(userId);

      expect(managedUserWalletService.createWallet).not.toHaveBeenCalled();
      expect(updateWalletById).not.toHaveBeenCalled();
      expect(result).toEqual(existingWallet);
    });
  });

  describe("ensureTeamWallet", () => {
    it("creates the team organization's wallet and saves a derived address", async () => {
      const organizationId = faker.string.uuid();
      const creatorId = faker.string.uuid();
      const bareWallet = createOrganizationWallet({ organizationId, address: null as unknown as string, activatedAt: null });
      const getOrCreateOrganizationWallet = vi.fn().mockResolvedValue({ wallet: bareWallet, isNew: true });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...bareWallet, ...patch }));

      const di = setup({ getOrCreateOrganizationWallet, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createWallet.mockResolvedValue({ address: "akash1team" });

      const result = await di.resolve(WalletInitializerService).ensureTeamWallet({ id: organizationId, type: "team" }, creatorId);

      expect(getOrCreateOrganizationWallet).toHaveBeenCalledWith({ organizationId, createdByUserId: creatorId });
      expect(managedUserWalletService.createWallet).toHaveBeenCalledWith({ addressIndex: bareWallet.id });
      expect(updateWalletById).toHaveBeenCalledWith(bareWallet.id, { address: "akash1team" });
      expect(result).toMatchObject({ id: bareWallet.id, address: "akash1team", userId: null, isTrialing: false });
    });

    it("returns the existing team wallet without deriving an address again", async () => {
      const existingWallet = createOrganizationWallet();
      const getOrCreateOrganizationWallet = vi.fn().mockResolvedValue({ wallet: existingWallet, isNew: false });
      const updateWalletById = vi.fn();

      const di = setup({ getOrCreateOrganizationWallet, updateWalletById });

      const result = await di.resolve(WalletInitializerService).ensureTeamWallet({ id: existingWallet.organizationId!, type: "team" }, faker.string.uuid());

      expect(di.resolve(ManagedUserWalletService).createWallet).not.toHaveBeenCalled();
      expect(updateWalletById).not.toHaveBeenCalled();
      expect(result).toEqual(existingWallet);
    });

    it("refuses a personal organization, whose wallet is its owner's", async () => {
      const getOrCreateOrganizationWallet = vi.fn();
      const di = setup({ getOrCreateOrganizationWallet });

      await expect(di.resolve(WalletInitializerService).ensureTeamWallet({ id: faker.string.uuid(), type: "personal" }, faker.string.uuid())).rejects.toThrow(
        /is not a team organization/
      );
      expect(getOrCreateOrganizationWallet).not.toHaveBeenCalled();
    });
  });

  describe("activateReservationWallet", () => {
    it("stamps the activation on the reservation's own wallet, which the default scope hides", async () => {
      const claimActivation = vi.fn().mockResolvedValue(undefined);
      const di = setup({ claimActivation });
      const repository = di.resolve(UserWalletRepository) as MockProxy<UserWalletRepository>;

      await di.resolve(WalletInitializerService).activateReservationWallet(42);

      expect(repository.unscoped).toHaveBeenCalledWith("wallet-provisioning");
      expect(repository.withReservationWallets).toHaveBeenCalled();
      expect(claimActivation).toHaveBeenCalledWith(42, { endTrial: false });
    });
  });

  describe("ensureReservationWallet", () => {
    it("creates the reservation's wallet under its organization and saves a derived address without granting anything", async () => {
      const reservation = { id: faker.string.uuid(), organizationId: faker.string.uuid() };
      const bareWallet: UserWalletOutput = {
        ...createOrganizationWallet({ organizationId: reservation.organizationId, reservationId: reservation.id, activatedAt: null }),
        address: null
      };
      const getOrCreateReservationWallet = vi.fn().mockResolvedValue({ wallet: bareWallet, isNew: true });
      const updateWalletById = vi.fn().mockImplementation(async (id, patch) => ({ ...bareWallet, ...patch }));

      const di = setup({ getOrCreateReservationWallet, updateWalletById });
      const managedUserWalletService = di.resolve(ManagedUserWalletService) as MockProxy<ManagedUserWalletService>;
      managedUserWalletService.createWallet.mockResolvedValue({ address: "akash1reservation" });

      const result = await di.resolve(WalletInitializerService).ensureReservationWallet(reservation);

      expect(getOrCreateReservationWallet).toHaveBeenCalledWith({ reservationId: reservation.id, organizationId: reservation.organizationId });
      expect(managedUserWalletService.createWallet).toHaveBeenCalledWith({ addressIndex: bareWallet.id });
      expect(updateWalletById).toHaveBeenCalledWith(bareWallet.id, { address: "akash1reservation" });
      expect(managedUserWalletService.createAndAuthorizeTrialSpending).not.toHaveBeenCalled();
      expect(managedUserWalletService.authorizeSpending).not.toHaveBeenCalled();
      expect(result).toMatchObject({ id: bareWallet.id, address: "akash1reservation", reservationId: reservation.id, userId: null });
    });

    it("returns the reservation's existing wallet without deriving an address again", async () => {
      const existingWallet = createOrganizationWallet({ reservationId: faker.string.uuid() });
      const getOrCreateReservationWallet = vi.fn().mockResolvedValue({ wallet: existingWallet, isNew: false });
      const updateWalletById = vi.fn();

      const di = setup({ getOrCreateReservationWallet, updateWalletById });

      const result = await di
        .resolve(WalletInitializerService)
        .ensureReservationWallet({ id: existingWallet.reservationId!, organizationId: existingWallet.organizationId! });

      expect(di.resolve(ManagedUserWalletService).createWallet).not.toHaveBeenCalled();
      expect(updateWalletById).not.toHaveBeenCalled();
      expect(result).toEqual(existingWallet);
    });
  });

  function lockEnsuredWallet(getOrCreateWallet: UserWalletRepository["getOrCreate"] | undefined): UserWalletRepository["findOneByAndLock"] {
    return vi.fn(async () => (await vi.mocked(getOrCreateWallet)?.mock.results.at(-1)?.value)?.wallet);
  }

  function setup(input?: {
    getOrCreateWallet?: UserWalletRepository["getOrCreate"];
    getOrCreateOrganizationWallet?: UserWalletRepository["getOrCreateForOrganization"];
    getOrCreateReservationWallet?: UserWalletRepository["getOrCreateForReservation"];
    updateWalletById?: UserWalletRepository["updateById"];
    findWalletAndLock?: UserWalletRepository["findOneByAndLock"];
    deleteWalletById?: UserWalletRepository["deleteById"];
    activateLockedForAbuse?: UserWalletRepository["activateLockedForAbuse"];
    claimActivation?: UserWalletRepository["claimActivation"];
    findWalletByUserId?: UserWalletRepository["findOneByUserId"];
    userId?: string;
    user?: UserOutput;
    isProduction?: boolean;
    hasDuplicateFingerprint?: boolean;
    isFingerprintCheckEnabled?: boolean;
    isBlockedEmailDomain?: boolean;
    deletedAccountLockReason?: string;
    isRefusedAfterDeletion?: boolean;
    referralTrialDeploymentLimit?: number;
    isTrialHeld?: boolean;
  }) {
    const di = container.createChildContainer();
    di.registerInstance(TYPE_REGISTRY, new Registry());
    di.registerInstance(ManagedUserWalletService, mock<ManagedUserWalletService>());
    di.registerInstance(
      UserWalletRepository,
      mock<UserWalletRepository>({
        getOrCreate: input?.getOrCreateWallet,
        getOrCreateForOrganization: input?.getOrCreateOrganizationWallet,
        getOrCreateForReservation: input?.getOrCreateReservationWallet,
        updateById: input?.updateWalletById,
        findOneByAndLock: input?.findWalletAndLock ?? lockEnsuredWallet(input?.getOrCreateWallet),
        deleteById: input?.deleteWalletById ?? vi.fn(),
        activateLockedForAbuse: input?.activateLockedForAbuse,
        claimActivation: input?.claimActivation,
        findOneByUserId: input?.findWalletByUserId ?? vi.fn().mockResolvedValue(undefined),
        accessibleBy() {
          return this as unknown as UserWalletRepository;
        },
        unscoped: vi.fn().mockReturnThis(),
        withReservationWallets: vi.fn().mockReturnThis(),
        toPublic: (value, trialWindow) => ({
          ...value,
          isTrialing: !!value.isTrialing,
          isTrialRefused: false,
          trialEndsAt: trialWindow?.trialEndsAt ?? null,
          trialDurationDays: trialWindow?.trialDurationDays ?? null
        })
      }) as unknown as UserWalletRepository
    );
    di.registerInstance(
      AuthService,
      mock<AuthService>({
        ability: {},
        currentUser: input?.user ?? createUser({ id: input?.userId })
      })
    );
    di.registerInstance(DomainEventsService, mock<DomainEventsService>());
    di.registerInstance(
      LOGGER_FACTORY,
      vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>())
    );
    di.registerInstance(TxService, mock<TxService>({ transaction: vi.fn(cb => cb()), outsideTransaction: vi.fn(async cb => await cb()) }));
    di.registerInstance(
      ProviderJwtTokenService,
      mock<ProviderJwtTokenService>({
        generateJwtToken: vi.fn().mockResolvedValue("mock-jwt-token")
      })
    );
    di.registerInstance(ManagedSignerService, mock<ManagedSignerService>());

    di.registerInstance(
      FeatureFlagsService,
      mock<FeatureFlagsService>({
        isEnabledForSubject: vi.fn(() => input?.isFingerprintCheckEnabled ?? true)
      })
    );
    di.registerInstance(
      StripeService,
      mock<StripeService>({
        isProduction: input?.isProduction ?? false
      })
    );
    di.registerInstance(
      UserRepository,
      mock<UserRepository>({
        findById: vi.fn().mockResolvedValue(input?.user ?? createUser({ id: input?.userId, emailVerified: true })),
        findTrialUsersByFingerprint: vi.fn().mockResolvedValue(input?.hasDuplicateFingerprint ? [{ id: faker.string.uuid() }] : [])
      })
    );
    di.registerInstance(TrialActivationInstrumentationService, mock<TrialActivationInstrumentationService>());
    di.registerInstance(AccountStatusService, mock<AccountStatusService>({ findUserReasonOf: vi.fn().mockResolvedValue(null) }));
    di.registerInstance(TrialValidationService, mock<TrialValidationService>());
    di.registerInstance(
      BlockedEmailDomainService,
      mock<BlockedEmailDomainService>({ isBlockedEmail: vi.fn().mockResolvedValue(input?.isBlockedEmailDomain ?? false) })
    );
    di.registerInstance(
      DeletedAccountAbuseLockService,
      mock<DeletedAccountAbuseLockService>({ findLockReasonOf: vi.fn().mockResolvedValue(input?.deletedAccountLockReason) })
    );
    di.registerInstance(
      DeletedTrialAccountService,
      mock<DeletedTrialAccountService>({ refusesTrialOf: vi.fn().mockResolvedValue(input?.isRefusedAfterDeletion ?? false) })
    );
    di.registerInstance(
      ReferralService,
      mock<ReferralService>({
        getTrialDeploymentLimit: vi.fn().mockResolvedValue(input?.referralTrialDeploymentLimit),
        recordTrialGranted: vi.fn()
      })
    );
    di.registerInstance(TrialSignupHoldService, mock<TrialSignupHoldService>({ isHeld: vi.fn().mockResolvedValue(input?.isTrialHeld ?? false) }));

    container.clearInstances();

    return di;
  }
});
