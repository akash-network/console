import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";

import type { StripeService } from "@src/billing/services/stripe/stripe.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { TxService } from "@src/core/services/tx/tx.service";
import type { UserOutput, UserRepository } from "@src/user/repositories";
import type { BlockedEmailDomainService } from "@src/workload-abuse/services/blocked-email-domain/blocked-email-domain.service";
import type { TrialSignupHoldService } from "@src/workload-abuse/services/trial-signup-hold/trial-signup-hold.service";
import {
  EMAIL_VERIFICATION_REQUIRED_ERROR_CODE,
  TRIAL_BLOCKED_DOMAIN_MESSAGE,
  TRIAL_EMAIL_VERIFICATION_REQUIRED_MESSAGE,
  TRIAL_UNAVAILABLE_MESSAGE,
  TrialEligibilityService
} from "./trial-eligibility.service";

import { createUser } from "@test/seeders/user.seeder";

describe(TrialEligibilityService.name, () => {
  describe("assertEligible", () => {
    it("passes a user nothing refuses", async () => {
      const { service, user } = setup();

      await expect(service.assertEligible(user.id)).resolves.toBeUndefined();
    });

    it("asks a user who has not confirmed their email to confirm it, before any other refusal", async () => {
      const { service, user, userRepository, blockedEmailDomainService } = setup({
        user: createUser({ emailVerified: false, lastFingerprint: faker.string.alphanumeric(32) }),
        hasDuplicateFingerprint: true
      });

      await expect(service.assertEligible(user.id)).rejects.toMatchObject({
        status: 403,
        message: TRIAL_EMAIL_VERIFICATION_REQUIRED_MESSAGE,
        errorCode: EMAIL_VERIFICATION_REQUIRED_ERROR_CODE
      });
      expect(userRepository.findTrialUsersByFingerprint).not.toHaveBeenCalled();
      expect(blockedEmailDomainService.isBlockedEmail).not.toHaveBeenCalled();
    });

    it("refuses a user sharing a fingerprint with another trial account in production", async () => {
      const { service, user, userRepository, featureFlagsService } = setup({ hasDuplicateFingerprint: true });

      await expect(service.assertEligible(user.id)).rejects.toMatchObject({ status: 400, message: TRIAL_UNAVAILABLE_MESSAGE });
      expect(featureFlagsService.isEnabledForSubject).toHaveBeenCalledWith(FeatureFlags.TRIAL_FINGERPRINT_CHECK, user.id);
      expect(userRepository.findTrialUsersByFingerprint).toHaveBeenCalledWith(user.lastFingerprint, user.id);
    });

    it("leaves a shared fingerprint alone outside production, with the check off, or without a fingerprint", async () => {
      const notProduction = setup({ hasDuplicateFingerprint: true, isProduction: false });
      const checkOff = setup({ hasDuplicateFingerprint: true, isFingerprintCheckEnabled: false });
      const noFingerprint = setup({ hasDuplicateFingerprint: true, user: createUser({ emailVerified: true, lastFingerprint: null }) });

      await expect(notProduction.service.assertEligible(notProduction.user.id)).resolves.toBeUndefined();
      await expect(checkOff.service.assertEligible(checkOff.user.id)).resolves.toBeUndefined();
      await expect(noFingerprint.service.assertEligible(noFingerprint.user.id)).resolves.toBeUndefined();
      expect(noFingerprint.userRepository.findTrialUsersByFingerprint).not.toHaveBeenCalled();
    });

    it("refuses a user on a blocked email domain with the message naming the domain", async () => {
      const { service, user, blockedEmailDomainService } = setup({ isBlockedEmailDomain: true });

      await expect(service.assertEligible(user.id)).rejects.toMatchObject({ status: 400, message: TRIAL_BLOCKED_DOMAIN_MESSAGE });
      expect(blockedEmailDomainService.isBlockedEmail).toHaveBeenCalledWith(user.email);
    });

    it("refuses a held user with the generic message", async () => {
      const { service, user, trialSignupHoldService } = setup({ isHeld: true });

      await expect(service.assertEligible(user.id)).rejects.toMatchObject({ status: 400, message: TRIAL_UNAVAILABLE_MESSAGE });
      expect(trialSignupHoldService.isHeld).toHaveBeenCalledWith(user);
    });

    it("asks for no hold once a blocked domain has refused the user", async () => {
      const { service, user, trialSignupHoldService } = setup({ isBlockedEmailDomain: true, isHeld: true });

      await expect(service.assertEligible(user.id)).rejects.toMatchObject({ message: TRIAL_BLOCKED_DOMAIN_MESSAGE });
      expect(trialSignupHoldService.isHeld).not.toHaveBeenCalled();
    });

    it("passes a user that no longer exists, leaving the answer to the activation", async () => {
      const { service, userRepository, trialSignupHoldService } = setup();
      userRepository.findById.mockResolvedValue(undefined);

      await expect(service.assertEligible(faker.string.uuid())).resolves.toBeUndefined();
      expect(trialSignupHoldService.isHeld).not.toHaveBeenCalled();
    });
  });

  describe("isRefused", () => {
    it("answers no for a user nothing refuses", async () => {
      const { service, user } = setup();

      await expect(service.isRefused(user.id)).resolves.toBe(false);
    });

    it.each([{ hasDuplicateFingerprint: true }, { isBlockedEmailDomain: true }, { isHeld: true }])("answers yes for a user refused over %o", async refusal => {
      const { service, user } = setup(refusal);

      await expect(service.isRefused(user.id)).resolves.toBe(true);
    });

    it("leaves a shared fingerprint alone outside production, with the check off, or without a fingerprint", async () => {
      const notProduction = setup({ hasDuplicateFingerprint: true, isProduction: false });
      const checkOff = setup({ hasDuplicateFingerprint: true, isFingerprintCheckEnabled: false });
      const noFingerprint = setup({ hasDuplicateFingerprint: true, user: createUser({ emailVerified: true, lastFingerprint: null }) });

      await expect(notProduction.service.isRefused(notProduction.user.id)).resolves.toBe(false);
      await expect(checkOff.service.isRefused(checkOff.user.id)).resolves.toBe(false);
      await expect(noFingerprint.service.isRefused(noFingerprint.user.id)).resolves.toBe(false);
    });

    it("asks a user who has not confirmed their email to confirm it instead of answering", async () => {
      const { service, user, trialSignupHoldService } = setup({ user: createUser({ emailVerified: false }), isHeld: true });

      await expect(service.isRefused(user.id)).rejects.toMatchObject({
        status: 403,
        message: TRIAL_EMAIL_VERIFICATION_REQUIRED_MESSAGE,
        errorCode: EMAIL_VERIFICATION_REQUIRED_ERROR_CODE
      });
      expect(trialSignupHoldService.isHeld).not.toHaveBeenCalled();
    });

    it("asks for the hold with the user's own record, and only once nothing else refuses", async () => {
      const held = setup({ isHeld: true });
      const blocked = setup({ isBlockedEmailDomain: true, isHeld: true });

      await held.service.isRefused(held.user.id);
      await blocked.service.isRefused(blocked.user.id);

      expect(held.blockedEmailDomainService.isBlockedEmail).toHaveBeenCalledWith(held.user.email);
      expect(held.trialSignupHoldService.isHeld).toHaveBeenCalledWith(held.user);
      expect(blocked.trialSignupHoldService.isHeld).not.toHaveBeenCalled();
    });

    it("answers no for a user that no longer exists", async () => {
      const { service, userRepository, trialSignupHoldService } = setup();
      userRepository.findById.mockResolvedValue(undefined);

      await expect(service.isRefused(faker.string.uuid())).resolves.toBe(false);
      expect(trialSignupHoldService.isHeld).not.toHaveBeenCalled();
    });
  });

  describe("remembering a refusal", () => {
    const refusals = [{ hasDuplicateFingerprint: true }, { isBlockedEmailDomain: true }, { isHeld: true }];

    it.each(refusals)("marks the trial unavailable for a user whose activation is refused over %o", async refusal => {
      const { service, user, userRepository } = setup(refusal);

      await expect(service.assertEligible(user.id)).rejects.toMatchObject({ status: 400 });

      expect(userRepository.markTrialUnavailable).toHaveBeenCalledTimes(1);
      expect(userRepository.markTrialUnavailable).toHaveBeenCalledWith(user.id);
    });

    it.each(refusals)("marks the trial unavailable for a user whose spend is refused over %o", async refusal => {
      const { service, user, userRepository } = setup(refusal);

      await service.isRefused(user.id);

      expect(userRepository.markTrialUnavailable).toHaveBeenCalledTimes(1);
      expect(userRepository.markTrialUnavailable).toHaveBeenCalledWith(user.id);
    });

    it("marks it outside the transaction the refusal rolls back", async () => {
      const { service, user, userRepository, txService } = setup({ isHeld: true });
      txService.outsideTransaction.mockResolvedValue(undefined);

      await expect(service.assertNotHeld(user)).rejects.toMatchObject({ status: 400, message: TRIAL_UNAVAILABLE_MESSAGE });

      expect(txService.outsideTransaction).toHaveBeenCalledTimes(1);
      expect(userRepository.markTrialUnavailable).not.toHaveBeenCalled();
    });

    it("marks nothing for a user nothing refuses", async () => {
      const { service, user, userRepository } = setup();

      await service.assertEligible(user.id);
      await service.isRefused(user.id);

      expect(userRepository.markTrialUnavailable).not.toHaveBeenCalled();
    });

    it("marks nothing again for a user already marked, and still refuses them", async () => {
      const user = createUser({ emailVerified: true, trialUnavailableAt: faker.date.recent() });
      const { service, userRepository, txService } = setup({ user, isHeld: true });

      await expect(service.assertEligible(user.id)).rejects.toMatchObject({ status: 400, message: TRIAL_UNAVAILABLE_MESSAGE });
      await expect(service.isRefused(user.id)).resolves.toBe(true);

      expect(txService.outsideTransaction).not.toHaveBeenCalled();
      expect(userRepository.markTrialUnavailable).not.toHaveBeenCalled();
    });

    it("still refuses the user when the mark cannot be written, and logs the failure", async () => {
      const { service, user, userRepository, logger, createLogger } = setup({ isBlockedEmailDomain: true });
      const error = new Error("connection refused");
      userRepository.markTrialUnavailable.mockRejectedValue(error);

      await expect(service.assertEligible(user.id)).rejects.toMatchObject({ status: 400, message: TRIAL_BLOCKED_DOMAIN_MESSAGE });
      await expect(service.isRefused(user.id)).resolves.toBe(true);

      expect(createLogger).toHaveBeenCalledWith({ context: TrialEligibilityService.name });
      expect(logger.error).toHaveBeenCalledWith({ event: "TRIAL_UNAVAILABLE_MARK_FAILED", userId: user.id, error });
    });
  });

  describe("forgetRefusal", () => {
    it("clears the mark outside the transaction around it", async () => {
      const { service, user, userRepository, txService } = setup();

      await service.forgetRefusal(user.id);

      expect(txService.outsideTransaction).toHaveBeenCalledTimes(1);
      expect(userRepository.clearTrialUnavailable).toHaveBeenCalledTimes(1);
      expect(userRepository.clearTrialUnavailable).toHaveBeenCalledWith(user.id);
    });

    it("clears nothing on the connection of the transaction around it", async () => {
      const { service, user, userRepository, txService } = setup();
      txService.outsideTransaction.mockResolvedValue(undefined);

      await service.forgetRefusal(user.id);

      expect(userRepository.clearTrialUnavailable).not.toHaveBeenCalled();
    });

    it("logs a mark it could not clear instead of failing its caller", async () => {
      const { service, user, userRepository, logger } = setup();
      const error = new Error("canceling statement due to lock timeout");
      userRepository.clearTrialUnavailable.mockRejectedValue(error);

      await expect(service.forgetRefusal(user.id)).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith({ event: "TRIAL_UNAVAILABLE_CLEAR_FAILED", userId: user.id, error });
    });
  });

  function setup(input?: {
    user?: UserOutput;
    isProduction?: boolean;
    isFingerprintCheckEnabled?: boolean;
    hasDuplicateFingerprint?: boolean;
    isBlockedEmailDomain?: boolean;
    isHeld?: boolean;
  }) {
    const user = input?.user ?? createUser({ emailVerified: true, lastFingerprint: faker.string.alphanumeric(32) });
    const featureFlagsService = mock<FeatureFlagsService>({ isEnabledForSubject: vi.fn(() => input?.isFingerprintCheckEnabled ?? true) });
    const stripeService = mock<StripeService>({ isProduction: input?.isProduction ?? true });
    const userRepository = mock<UserRepository>({
      findById: vi.fn().mockResolvedValue(user),
      findTrialUsersByFingerprint: vi.fn().mockResolvedValue(input?.hasDuplicateFingerprint ? [{ id: faker.string.uuid() }] : [])
    });
    const blockedEmailDomainService = mock<BlockedEmailDomainService>({ isBlockedEmail: vi.fn().mockResolvedValue(input?.isBlockedEmailDomain ?? false) });
    const trialSignupHoldService = mock<TrialSignupHoldService>({ isHeld: vi.fn().mockResolvedValue(input?.isHeld ?? false) });
    const txService = mock<TxService>({ outsideTransaction: vi.fn(async cb => await cb()) });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const service = new TrialEligibilityService(
      featureFlagsService,
      stripeService,
      userRepository,
      blockedEmailDomainService,
      trialSignupHoldService,
      txService,
      createLogger
    );

    return {
      service,
      user,
      featureFlagsService,
      stripeService,
      userRepository,
      blockedEmailDomainService,
      trialSignupHoldService,
      txService,
      logger,
      createLogger
    };
  }
});
