import { mock } from "@akashnetwork/dev-config/test/mock";
import type { CreateLogger } from "@akashnetwork/logging";
import { describe, expect, it, vi } from "bun:test";

import type { ReferralRepository } from "@src/affiliate/repositories/referral/referral.repository";
import type { AffiliateService } from "@src/affiliate/services/affiliate/affiliate.service";
import type { BillingConfig } from "@src/billing/providers";
import type { UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { UserRepository } from "@src/user/repositories/user/user.repository";
import { ReferralService } from "./referral.service";

import { createAffiliate } from "@test/seeders/affiliate.seeder";
import { createReferral } from "@test/seeders/referral.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(ReferralService.name, () => {
  describe("attribute", () => {
    it("checks the affiliate program flag for the affiliate who owns the code", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const { service, affiliateService, featureFlagsService } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);

      await service.attribute({ referredUser: createUser({ id: "referred-user-id" }), code: "friendcode" });

      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.AFFILIATE_PROGRAM, { userId: affiliate.userId });
    });

    it("logs REFERRAL_CODE_IGNORED and inserts nothing when the affiliate program flag is off for the affiliate", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const { service, affiliateService, referralRepository, analyticsService, featureFlagsService, logger } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);
      featureFlagsService.isEnabled.mockReturnValue(false);

      await service.attribute({ referredUser: createUser({ id: "referred-user-id" }), code: "friendcode" });

      expect(referralRepository.createIfAbsent).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith({ event: "REFERRAL_CODE_IGNORED", code: "friendcode", reason: "program_disabled" });
    });

    it("logs REFERRAL_CODE_IGNORED and inserts nothing for an unknown, malformed or revoked code", async () => {
      const { service, affiliateService, referralRepository, logger } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(undefined);

      await service.attribute({ referredUser: createUser({ id: "referred-user-id" }), code: "bad-code" });

      expect(referralRepository.createIfAbsent).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith({ event: "REFERRAL_CODE_IGNORED", code: "bad-code", reason: "unknown_or_revoked" });
    });

    it("logs REFERRAL_CODE_IGNORED and inserts nothing when the referred user is the affiliate themself", async () => {
      const affiliate = createAffiliate({ userId: "referred-user-id" });
      const { service, affiliateService, referralRepository, logger } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);

      await service.attribute({ referredUser: createUser({ id: "referred-user-id" }), code: affiliate.code });

      expect(referralRepository.createIfAbsent).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith({ event: "REFERRAL_CODE_IGNORED", code: affiliate.code, reason: "self_referral" });
    });

    it("creates the referral, tracks referral_signup and logs REFERRAL_ATTRIBUTED for a valid code", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const referral = createReferral({ referredUserId: "referred-user-id", affiliateId: affiliate.id });
      const { service, affiliateService, referralRepository, analyticsService, logger } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);
      referralRepository.createIfAbsent.mockResolvedValue(referral);

      await service.attribute({ referredUser: createUser({ id: "referred-user-id" }), code: "friendcode" });

      expect(referralRepository.createIfAbsent).toHaveBeenCalledWith({ referredUserId: "referred-user-id", affiliateId: affiliate.id });
      expect(analyticsService.track).toHaveBeenCalledWith("referred-user-id", "referral_signup", {
        affiliate_id: affiliate.id,
        affiliate_code: affiliate.code
      });
      expect(logger.info).toHaveBeenCalledWith({
        event: "REFERRAL_ATTRIBUTED",
        referredUserId: "referred-user-id",
        affiliateId: affiliate.id,
        code: affiliate.code
      });
    });

    it("does not track or log attribution when the user was already referred", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const { service, affiliateService, referralRepository, analyticsService, logger } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);
      referralRepository.createIfAbsent.mockResolvedValue(undefined);

      await service.attribute({ referredUser: createUser({ id: "referred-user-id" }), code: "friendcode" });

      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalled();
    });

    it("logs REFERRAL_CODE_IGNORED and inserts nothing when the referred account shares the affiliate's device", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const referredUser = createUser({ id: "referred-user-id", lastFingerprint: "shared-fingerprint" });
      const { service, affiliateService, referralRepository, userRepository, analyticsService, logger } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);
      userRepository.findById.mockResolvedValue(createUser({ id: affiliate.userId, lastFingerprint: "shared-fingerprint" }));

      await service.attribute({ referredUser, code: "friendcode" });

      expect(userRepository.findById).toHaveBeenCalledWith(affiliate.userId);
      expect(referralRepository.createIfAbsent).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({
        event: "REFERRAL_CODE_IGNORED",
        code: "friendcode",
        reason: "same_account_holder",
        referredUserId: "referred-user-id",
        affiliateId: affiliate.id
      });
    });

    it("inserts nothing when the referred account's email is a variant of the affiliate's", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const referredUser = createUser({ id: "referred-user-id", email: "Jane+second@Example.com" });
      const { service, affiliateService, referralRepository, userRepository } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);
      userRepository.findById.mockResolvedValue(createUser({ id: affiliate.userId, email: "jane@example.com" }));

      await service.attribute({ referredUser, code: "friendcode" });

      expect(referralRepository.createIfAbsent).not.toHaveBeenCalled();
    });

    it("creates the referral when the referred account belongs to someone other than the affiliate", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const referredUser = createUser({ id: "referred-user-id", email: "sam@example.com", lastFingerprint: "referred-fingerprint" });
      const { service, affiliateService, referralRepository, userRepository } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);
      userRepository.findById.mockResolvedValue(createUser({ id: affiliate.userId, email: "jane@example.com", lastFingerprint: "affiliate-fingerprint" }));

      await service.attribute({ referredUser, code: "friendcode" });

      expect(referralRepository.createIfAbsent).toHaveBeenCalledWith({ referredUserId: "referred-user-id", affiliateId: affiliate.id });
    });

    it("creates the referral when neither account has a device on record", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const referredUser = createUser({ id: "referred-user-id", email: "sam@example.com", lastFingerprint: null });
      const { service, affiliateService, referralRepository, userRepository } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);
      userRepository.findById.mockResolvedValue(createUser({ id: affiliate.userId, email: "jane@example.com", lastFingerprint: null }));

      await service.attribute({ referredUser, code: "friendcode" });

      expect(referralRepository.createIfAbsent).toHaveBeenCalledWith({ referredUserId: "referred-user-id", affiliateId: affiliate.id });
    });

    it("creates the referral when neither account has an email on record", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const referredUser = createUser({ id: "referred-user-id", email: null, lastFingerprint: "referred-fingerprint" });
      const { service, affiliateService, referralRepository, userRepository } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);
      userRepository.findById.mockResolvedValue(createUser({ id: affiliate.userId, email: null, lastFingerprint: "affiliate-fingerprint" }));

      await service.attribute({ referredUser, code: "friendcode" });

      expect(referralRepository.createIfAbsent).toHaveBeenCalledWith({ referredUserId: "referred-user-id", affiliateId: affiliate.id });
    });

    it("creates the referral when the affiliate's account is not found", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const { service, affiliateService, referralRepository, userRepository } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);
      userRepository.findById.mockResolvedValue(undefined);

      await service.attribute({ referredUser: createUser({ id: "referred-user-id" }), code: "friendcode" });

      expect(referralRepository.createIfAbsent).toHaveBeenCalledWith({ referredUserId: "referred-user-id", affiliateId: affiliate.id });
    });
  });

  describe("checkCode", () => {
    it("returns the referral trial credits in dollars for an active code whose affiliate has the program enabled", async () => {
      const affiliate = createAffiliate({ code: "friendcode" });
      const { service, affiliateService, featureFlagsService } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(affiliate);

      const result = await service.checkCode("FriendCode");

      expect(affiliateService.findActiveByCode).toHaveBeenCalledWith("FriendCode");
      expect(featureFlagsService.isEnabledForSubject).toHaveBeenCalledWith(FeatureFlags.AFFILIATE_PROGRAM, affiliate.userId);
      expect(result).toEqual({ valid: true, trialCreditsUsd: 5 });
    });

    it("returns invalid for an unknown, malformed or revoked code", async () => {
      const { service, affiliateService, featureFlagsService } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(undefined);

      const result = await service.checkCode("bad-code");

      expect(result).toEqual({ valid: false });
      expect(featureFlagsService.isEnabledForSubject).not.toHaveBeenCalled();
    });

    it("returns invalid when the affiliate program flag is off for the affiliate", async () => {
      const { service, affiliateService, featureFlagsService } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(createAffiliate({ code: "friendcode" }));
      featureFlagsService.isEnabledForSubject.mockReturnValue(false);

      const result = await service.checkCode("friendcode");

      expect(result).toEqual({ valid: false });
    });

    it("reads the program flag for the affiliate alone, whoever is asking", async () => {
      const { service, affiliateService, featureFlagsService } = setup();
      affiliateService.findActiveByCode.mockResolvedValue(createAffiliate({ code: "friendcode" }));
      featureFlagsService.isEnabled.mockReturnValue(false);

      const result = await service.checkCode("friendcode");

      expect(result).toEqual({ valid: true, trialCreditsUsd: 5 });
    });
  });

  describe("getTrialDeploymentLimit", () => {
    it("returns the referral trial deployment allowance when the user was referred", async () => {
      const referral = createReferral({ referredUserId: "referred-user-id" });
      const { service, referralRepository, billingConfig } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(referral);

      const result = await service.getTrialDeploymentLimit("referred-user-id");

      expect(result).toBe(billingConfig.REFERRAL_TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT);
    });

    it("returns undefined when the user was never referred", async () => {
      const { service, referralRepository } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(undefined);

      const result = await service.getTrialDeploymentLimit("not-referred-user-id");

      expect(result).toBeUndefined();
    });
  });

  describe("recordTrialGranted", () => {
    it("records the granted deployment limit as trial credit cents on the referral", async () => {
      const referral = createReferral({ referredUserId: "referred-user-id" });
      const { service, referralRepository } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(referral);

      await service.recordTrialGranted("referred-user-id", 5_000_000);

      expect(referralRepository.updateById).toHaveBeenCalledWith(referral.id, { trialCreditsCents: 500 });
    });

    it("does nothing when the user was never referred", async () => {
      const { service, referralRepository } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(undefined);

      await service.recordTrialGranted("not-referred-user-id", 5_000_000);

      expect(referralRepository.updateById).not.toHaveBeenCalled();
    });
  });

  describe("getReferral", () => {
    it("returns null when the user was never referred", async () => {
      const { service, referralRepository } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(undefined);

      const result = await service.getReferral("not-referred-user-id");

      expect(result).toBeNull();
    });

    it("returns the recorded trial credits in dollars once the trial was granted", async () => {
      const referral = createReferral({ referredUserId: "referred-user-id", trialCreditsCents: 500 });
      const { service, referralRepository } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(referral);

      const result = await service.getReferral("referred-user-id");

      expect(result).toEqual({ trialCreditsUsd: 5 });
    });

    it("returns zero trial credits when the recorded amount is exactly zero cents", async () => {
      const referral = createReferral({ referredUserId: "referred-user-id", trialCreditsCents: 0 });
      const { service, referralRepository } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(referral);

      const result = await service.getReferral("referred-user-id");

      expect(result).toEqual({ trialCreditsUsd: 0 });
    });

    it("falls back to the configured referral trial amount before the trial is granted", async () => {
      const referral = createReferral({ referredUserId: "referred-user-id", trialCreditsCents: null });
      const { service, referralRepository, userWalletRepository, billingConfig } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(referral);
      userWalletRepository.findOneByUserId.mockResolvedValue(createUserWallet({ userId: "referred-user-id", activatedAt: null }));

      const result = await service.getReferral("referred-user-id");

      expect(result).toEqual({ trialCreditsUsd: billingConfig.REFERRAL_TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT / 1_000_000 });
    });

    it("falls back to the configured referral trial amount when the user has no wallet yet", async () => {
      const referral = createReferral({ referredUserId: "referred-user-id", trialCreditsCents: null });
      const { service, referralRepository, userWalletRepository } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(referral);
      userWalletRepository.findOneByUserId.mockResolvedValue(undefined);

      const result = await service.getReferral("referred-user-id");

      expect(result).toEqual({ trialCreditsUsd: 5 });
    });

    it("returns null when the wallet was activated without the referral trial", async () => {
      const referral = createReferral({ referredUserId: "referred-user-id", trialCreditsCents: null });
      const { service, referralRepository, userWalletRepository } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(referral);
      userWalletRepository.findOneByUserId.mockResolvedValue(createUserWallet({ userId: "referred-user-id", activatedAt: new Date() }));

      const result = await service.getReferral("referred-user-id");

      expect(result).toBeNull();
      expect(userWalletRepository.unscoped).toHaveBeenCalledWith("referral-trial");
      expect(userWalletRepository.findOneByUserId).toHaveBeenCalledWith("referred-user-id");
    });

    it("returns the recorded trial credits when the wallet is already activated", async () => {
      const referral = createReferral({ referredUserId: "referred-user-id", trialCreditsCents: 500 });
      const { service, referralRepository, userWalletRepository } = setup();
      referralRepository.findByReferredUserId.mockResolvedValue(referral);
      userWalletRepository.findOneByUserId.mockResolvedValue(createUserWallet({ userId: "referred-user-id", activatedAt: new Date() }));

      const result = await service.getReferral("referred-user-id");

      expect(result).toEqual({ trialCreditsUsd: 5 });
    });

    it("returns the granted trial credits when the trial is activated between its two reads", async () => {
      const { service, referralRepository, userWalletRepository } = setup();
      let isActivationCommitted = false;
      userWalletRepository.findOneByUserId.mockImplementation(async () => {
        const wallet = createUserWallet({ userId: "referred-user-id", activatedAt: isActivationCommitted ? new Date() : null });
        isActivationCommitted = true;
        return wallet;
      });
      referralRepository.findByReferredUserId.mockImplementation(async () => {
        const referral = createReferral({ referredUserId: "referred-user-id", trialCreditsCents: isActivationCommitted ? 500 : null });
        isActivationCommitted = true;
        return referral;
      });

      const result = await service.getReferral("referred-user-id");

      expect(result).toEqual({ trialCreditsUsd: 5 });
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: ReferralService.name });
  });

  function setup() {
    const referralRepository = mock<ReferralRepository>();
    const affiliateService = mock<AffiliateService>();
    const analyticsService = mock<AnalyticsService>();
    const featureFlagsService = mock<FeatureFlagsService>();
    const userRepository = mock<UserRepository>();
    featureFlagsService.isEnabled.mockReturnValue(true);
    featureFlagsService.isEnabledForSubject.mockReturnValue(true);
    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.unscoped.mockReturnValue(userWalletRepository);
    const billingConfig = mock<BillingConfig>({ REFERRAL_TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT: 5_000_000 });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new ReferralService(
      referralRepository,
      affiliateService,
      analyticsService,
      featureFlagsService,
      userRepository,
      userWalletRepository,
      billingConfig,
      createLogger
    );

    return {
      service,
      referralRepository,
      affiliateService,
      analyticsService,
      featureFlagsService,
      userRepository,
      userWalletRepository,
      billingConfig,
      logger,
      createLogger
    };
  }
});
