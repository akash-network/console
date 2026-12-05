import { mock } from "@akashnetwork/dev-config/test/mock";
import type { CreateLogger } from "@akashnetwork/logging";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import { PostgresError } from "postgres";

import type { AffiliateRepository } from "@src/affiliate/repositories/affiliate/affiliate.repository";
import type { ReferralRepository } from "@src/affiliate/repositories/referral/referral.repository";
import type { BillingConfig } from "@src/billing/providers";
import type { AffiliateCommissionEntry, StripeTransactionRepository } from "@src/billing/repositories";
import type { UserRepository } from "@src/user/repositories";
import { AffiliateService } from "./affiliate.service";

import { createAffiliate } from "@test/seeders/affiliate.seeder";
import { generateDatabaseStripeTransaction } from "@test/seeders/database-stripe-transaction.seeder";
import { createUser } from "@test/seeders/user.seeder";

describe(AffiliateService.name, () => {
  describe("approve", () => {
    it("creates a row with a generated code when approving a new affiliate by userId", async () => {
      const { service, affiliateRepository, created } = setup();
      const userId = created.userId;

      const result = await service.approve({ userId, actor: "ops@akash.network" });

      expect(affiliateRepository.create).toHaveBeenCalledWith({
        userId,
        code: expect.stringMatching(/^[a-z0-9]{8}$/),
        approvedAt: expect.any(Date),
        approvedBy: "ops@akash.network"
      });
      expect(result).toEqual(created);
    });

    it("logs AFFILIATE_APPROVED with the actor, user and code", async () => {
      const { service, logger, created } = setup();

      await service.approve({ userId: created.userId, actor: "ops@akash.network" });

      expect(logger.info).toHaveBeenCalledWith({
        event: "AFFILIATE_APPROVED",
        actor: "ops@akash.network",
        userId: created.userId,
        code: created.code
      });
    });

    it("resolves the user by email when exactly one user has verified it", async () => {
      const { service, affiliateRepository, userRepository } = setup();
      const user = createUser();
      userRepository.findIdsWithVerifiedEmail.mockResolvedValue([{ id: user.id }]);

      await service.approve({ email: user.email!, actor: "ops@akash.network" });

      expect(userRepository.findIdsWithVerifiedEmail).toHaveBeenCalledWith(user.email);
      expect(affiliateRepository.findByUserId).toHaveBeenCalledWith(user.id);
    });

    it("rejects with 404 when no user has verified the email", async () => {
      const { service, userRepository } = setup();
      userRepository.findIdsWithVerifiedEmail.mockResolvedValue([]);

      await expect(service.approve({ email: "nobody@example.com", actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 404,
        message: "No user has verified this email",
        errorCode: "affiliate_user_not_found"
      });
    });

    it("rejects with 409 when several users share the email", async () => {
      const { service, userRepository } = setup();
      userRepository.findIdsWithVerifiedEmail.mockResolvedValue([{ id: createUser().id }, { id: createUser().id }]);

      await expect(service.approve({ email: "shared@example.com", actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 409,
        message: "Several users share this email; approve by userId instead",
        errorCode: "affiliate_email_ambiguous"
      });
    });

    it("rejects with 400 when neither a userId nor an email is given", async () => {
      const { service } = setup();

      await expect(service.approve({ actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 400,
        message: "Provide a userId or an email",
        errorCode: "affiliate_user_required"
      });
    });

    it("rejects with 404 when the given userId does not exist", async () => {
      const { service, userRepository, affiliateRepository } = setup();
      userRepository.findById.mockResolvedValue(undefined);

      await expect(service.approve({ userId: "missing-user-id", actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 404,
        message: "No user with this id was found",
        errorCode: "affiliate_user_not_found"
      });
      expect(affiliateRepository.findByUserId).not.toHaveBeenCalled();
    });

    it("trims and lowercases a custom code before storing it", async () => {
      const { service, affiliateRepository, created } = setup();

      await service.approve({ userId: created.userId, code: "  Creator-1 ", actor: "ops@akash.network" });

      expect(affiliateRepository.create).toHaveBeenCalledWith(expect.objectContaining({ code: "creator-1" }));
    });

    it.each(["a", "-ab", "has space"])("rejects with 400 for the invalid code %j", async invalidCode => {
      const { service, affiliateRepository, created } = setup();

      await expect(service.approve({ userId: created.userId, code: invalidCode, actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 400,
        message: "Invalid affiliate code",
        errorCode: "affiliate_code_invalid"
      });
      expect(affiliateRepository.create).not.toHaveBeenCalled();
    });

    it("rejects with 409 when the given code is already used by another affiliate", async () => {
      const { service, affiliateRepository, created } = setup();
      affiliateRepository.findByCode.mockResolvedValue(createAffiliate({ id: "another-affiliate-id" }));

      await expect(service.approve({ userId: created.userId, code: "taken", actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 409,
        message: "This code is already used by another affiliate",
        errorCode: "affiliate_code_taken"
      });
      expect(affiliateRepository.create).not.toHaveBeenCalled();
    });

    it("retries generating a code when the first candidate collides", async () => {
      const { service, affiliateRepository, created } = setup();
      affiliateRepository.findByCode.mockResolvedValueOnce(createAffiliate({ id: "another-affiliate-id" })).mockResolvedValueOnce(undefined);

      await service.approve({ userId: created.userId, actor: "ops@akash.network" });

      expect(affiliateRepository.findByCode).toHaveBeenCalledTimes(2);
      expect(affiliateRepository.create).toHaveBeenCalledTimes(1);
    });

    it("gives up generating a unique code after exhausting its attempts", async () => {
      const { service, affiliateRepository, created } = setup();
      affiliateRepository.findByCode.mockResolvedValue(createAffiliate({ id: "another-affiliate-id" }));

      await expect(service.approve({ userId: created.userId, actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 500,
        message: "Could not generate a unique affiliate code",
        errorCode: "affiliate_code_generation_failed"
      });
      expect(affiliateRepository.findByCode).toHaveBeenCalledTimes(5);
      expect(affiliateRepository.create).not.toHaveBeenCalled();
    });

    it("converts a concurrent user_id conflict on create into a 409, for a given code", async () => {
      const { service, affiliateRepository, created } = setup();
      affiliateRepository.create.mockRejectedValue(createUniqueViolation("affiliates_user_id_unique"));

      await expect(service.approve({ userId: created.userId, code: "taken-later", actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 409,
        message: "This user is already an approved affiliate",
        errorCode: "affiliate_already_approved"
      });
    });

    it("converts a concurrent code conflict on create into a 409, for a given code", async () => {
      const { service, affiliateRepository, created } = setup();
      affiliateRepository.create.mockRejectedValue(createUniqueViolation("affiliates_code_unique"));

      await expect(service.approve({ userId: created.userId, code: "raced-code", actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 409,
        message: "This code is already used by another affiliate",
        errorCode: "affiliate_code_taken"
      });
    });

    it("converts a concurrent user_id conflict while generating a code into a 409 without retrying", async () => {
      const { service, affiliateRepository, created } = setup();
      affiliateRepository.create.mockRejectedValue(createUniqueViolation("affiliates_user_id_unique"));

      await expect(service.approve({ userId: created.userId, actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 409,
        message: "This user is already an approved affiliate",
        errorCode: "affiliate_already_approved"
      });
      expect(affiliateRepository.create).toHaveBeenCalledTimes(1);
    });

    it("retries generating a code when the write races another insert of the same candidate", async () => {
      const { service, affiliateRepository, created } = setup();
      affiliateRepository.create.mockRejectedValueOnce(createUniqueViolation("affiliates_code_unique")).mockResolvedValueOnce(created);

      const result = await service.approve({ userId: created.userId, actor: "ops@akash.network" });

      expect(result).toEqual(created);
      expect(affiliateRepository.create).toHaveBeenCalledTimes(2);
    });

    it("rethrows a create failure that is not a unique violation", async () => {
      const { service, affiliateRepository, created } = setup();
      const error = new Error("connection reset");
      affiliateRepository.create.mockRejectedValue(error);

      await expect(service.approve({ userId: created.userId, code: "some-code", actor: "ops@akash.network" })).rejects.toBe(error);
    });

    it("rethrows a create failure that is not a unique violation while generating a code", async () => {
      const { service, affiliateRepository, created } = setup();
      const error = new Error("connection reset");
      affiliateRepository.create.mockRejectedValue(error);

      await expect(service.approve({ userId: created.userId, actor: "ops@akash.network" })).rejects.toBe(error);
    });

    it("rejects with 409 when the user already has an active affiliate", async () => {
      const { service, affiliateRepository, created } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(createAffiliate({ userId: created.userId, revokedAt: null }));

      await expect(service.approve({ userId: created.userId, actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 409,
        message: "This user is already an approved affiliate",
        errorCode: "affiliate_already_approved"
      });
      expect(affiliateRepository.create).not.toHaveBeenCalled();
    });

    it("re-approves a revoked affiliate, clearing the revoked fields and keeping the existing code", async () => {
      const { service, affiliateRepository, created } = setup();
      const existing = createAffiliate({ userId: created.userId, code: "old-code", revokedAt: new Date().toISOString(), revokedBy: "ops@akash.network" });
      affiliateRepository.findByUserId.mockResolvedValue(existing);

      await service.approve({ userId: created.userId, actor: "new-ops@akash.network" });

      expect(affiliateRepository.reapproveIfRevoked).toHaveBeenCalledWith(existing.id, {
        code: "old-code",
        approvedAt: expect.any(Date),
        approvedBy: "new-ops@akash.network"
      });
    });

    it("returns the re-approved affiliate", async () => {
      const { service, affiliateRepository, created } = setup();
      const existing = createAffiliate({ userId: created.userId, revokedAt: new Date().toISOString(), revokedBy: "ops@akash.network" });
      affiliateRepository.findByUserId.mockResolvedValue(existing);
      const reapproved = createAffiliate({ ...existing, revokedAt: null, revokedBy: null });
      affiliateRepository.reapproveIfRevoked.mockResolvedValue(reapproved);

      const result = await service.approve({ userId: created.userId, actor: "new-ops@akash.network" });

      expect(result).toEqual(reapproved);
    });

    it("rejects with 409 when a concurrent request re-approved the affiliate first", async () => {
      const { service, affiliateRepository, created, logger } = setup();
      const existing = createAffiliate({ userId: created.userId, revokedAt: new Date().toISOString(), revokedBy: "ops@akash.network" });
      affiliateRepository.findByUserId.mockResolvedValue(existing);
      affiliateRepository.reapproveIfRevoked.mockResolvedValue(undefined);

      await expect(service.approve({ userId: created.userId, actor: "new-ops@akash.network" })).rejects.toMatchObject({
        status: 409,
        message: "This user is already an approved affiliate",
        errorCode: "affiliate_already_approved"
      });
      expect(logger.info).not.toHaveBeenCalled();
    });

    it("replaces the code of a re-approved affiliate only when a new code is given", async () => {
      const { service, affiliateRepository, created } = setup();
      const existing = createAffiliate({ userId: created.userId, code: "old-code", revokedAt: new Date().toISOString(), revokedBy: "ops@akash.network" });
      affiliateRepository.findByUserId.mockResolvedValue(existing);

      await service.approve({ userId: created.userId, code: "new-code", actor: "new-ops@akash.network" });

      expect(affiliateRepository.reapproveIfRevoked).toHaveBeenCalledWith(existing.id, expect.objectContaining({ code: "new-code" }));
    });

    it("re-approves with the same code already assigned to the affiliate", async () => {
      const { service, affiliateRepository, created } = setup();
      const existing = createAffiliate({ userId: created.userId, code: "same-code", revokedAt: new Date().toISOString(), revokedBy: "ops@akash.network" });
      affiliateRepository.findByUserId.mockResolvedValue(existing);
      affiliateRepository.findByCode.mockResolvedValue(existing);

      await service.approve({ userId: created.userId, code: "same-code", actor: "new-ops@akash.network" });

      expect(affiliateRepository.reapproveIfRevoked).toHaveBeenCalledWith(existing.id, expect.objectContaining({ code: "same-code" }));
    });

    it("converts a concurrent code conflict on re-approval into a 409", async () => {
      const { service, affiliateRepository, created } = setup();
      const existing = createAffiliate({ userId: created.userId, code: "old-code", revokedAt: new Date().toISOString(), revokedBy: "ops@akash.network" });
      affiliateRepository.findByUserId.mockResolvedValue(existing);
      affiliateRepository.reapproveIfRevoked.mockRejectedValue(createUniqueViolation("affiliates_code_unique"));

      await expect(service.approve({ userId: created.userId, code: "new-code", actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 409,
        message: "This code is already used by another affiliate",
        errorCode: "affiliate_code_taken"
      });
    });

    it("rethrows a re-approval update failure that is not a unique violation", async () => {
      const { service, affiliateRepository, created } = setup();
      const existing = createAffiliate({ userId: created.userId, code: "old-code", revokedAt: new Date().toISOString(), revokedBy: "ops@akash.network" });
      affiliateRepository.findByUserId.mockResolvedValue(existing);
      const error = new Error("connection reset");
      affiliateRepository.reapproveIfRevoked.mockRejectedValue(error);

      await expect(service.approve({ userId: created.userId, actor: "ops@akash.network" })).rejects.toBe(error);
    });
  });

  describe("enroll", () => {
    it("creates a row with a generated code for the user and logs the approval", async () => {
      const { service, affiliateRepository, logger, created } = setup();

      await expect(service.enroll({ userId: created.userId, actor: "self-service" })).resolves.toEqual(created);

      expect(affiliateRepository.create).toHaveBeenCalledWith({
        userId: created.userId,
        code: expect.stringMatching(/^[a-z0-9]{8}$/),
        approvedAt: expect.any(Date),
        approvedBy: "self-service"
      });
      expect(logger.info).toHaveBeenCalledWith({ event: "AFFILIATE_APPROVED", actor: "self-service", userId: created.userId, code: created.code });
    });

    it("refuses with 409 instead of reinstating when the user already has a row, revoked or not", async () => {
      const { service, affiliateRepository, logger, created } = setup();
      affiliateRepository.create.mockRejectedValue(createUniqueViolation("affiliates_user_id_unique"));

      await expect(service.enroll({ userId: created.userId, actor: "self-service" })).rejects.toMatchObject({
        status: 409,
        errorCode: "affiliate_already_approved"
      });
      expect(affiliateRepository.reapproveIfRevoked).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalled();
    });
  });

  describe("revoke", () => {
    it("rejects with 404 for an unknown code", async () => {
      const { service, affiliateRepository } = setup();
      affiliateRepository.findByCode.mockResolvedValue(undefined);

      await expect(service.revoke({ code: "unknown", actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 404,
        message: "No affiliate with this code was found",
        errorCode: "affiliate_not_found"
      });
    });

    it("rejects with 404 for a malformed code without reaching the repository", async () => {
      const { service, affiliateRepository } = setup();

      await expect(service.revoke({ code: "a", actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 404,
        message: "No affiliate with this code was found",
        errorCode: "affiliate_not_found"
      });
      expect(affiliateRepository.findByCode).not.toHaveBeenCalled();
    });

    it("sets revokedAt and revokedBy on an active affiliate", async () => {
      const { service, affiliateRepository } = setup();
      const active = createAffiliate({ revokedAt: null });
      affiliateRepository.findByCode.mockResolvedValue(active);

      await service.revoke({ code: active.code, actor: "ops@akash.network" });

      expect(affiliateRepository.revokeIfActive).toHaveBeenCalledWith(active.id, { revokedAt: expect.any(Date), revokedBy: "ops@akash.network" });
    });

    it("logs AFFILIATE_REVOKED and returns the revoked affiliate when revoking an active affiliate", async () => {
      const { service, affiliateRepository, logger } = setup();
      const active = createAffiliate({ revokedAt: null });
      affiliateRepository.findByCode.mockResolvedValue(active);
      const revoked = createAffiliate({ ...active, revokedAt: new Date().toISOString(), revokedBy: "ops@akash.network" });
      affiliateRepository.revokeIfActive.mockResolvedValue(revoked);

      const result = await service.revoke({ code: active.code, actor: "ops@akash.network" });

      expect(result).toEqual(revoked);
      expect(logger.info).toHaveBeenCalledWith({ event: "AFFILIATE_REVOKED", actor: "ops@akash.network", userId: active.userId, code: active.code });
    });

    it("returns the revocation a concurrent request wrote without logging again", async () => {
      const { service, affiliateRepository, logger } = setup();
      const active = createAffiliate({ revokedAt: null });
      affiliateRepository.findByCode.mockResolvedValue(active);
      affiliateRepository.revokeIfActive.mockResolvedValue(undefined);
      const revokedByOther = createAffiliate({ ...active, revokedAt: new Date().toISOString(), revokedBy: "other-ops@akash.network" });
      affiliateRepository.findById.mockResolvedValue(revokedByOther);

      const result = await service.revoke({ code: active.code, actor: "ops@akash.network" });

      expect(result).toEqual(revokedByOther);
      expect(affiliateRepository.findById).toHaveBeenCalledWith(active.id);
      expect(logger.info).not.toHaveBeenCalled();
    });

    it("rejects with 404 when the affiliate is gone by the time a concurrent revocation is read", async () => {
      const { service, affiliateRepository } = setup();
      const active = createAffiliate({ revokedAt: null });
      affiliateRepository.findByCode.mockResolvedValue(active);
      affiliateRepository.revokeIfActive.mockResolvedValue(undefined);
      affiliateRepository.findById.mockResolvedValue(undefined);

      await expect(service.revoke({ code: active.code, actor: "ops@akash.network" })).rejects.toMatchObject({
        status: 404,
        message: "No affiliate with this code was found",
        errorCode: "affiliate_not_found"
      });
    });

    it("returns an already-revoked affiliate unchanged without updating or logging again", async () => {
      const { service, affiliateRepository, logger } = setup();
      const revoked = createAffiliate({ revokedAt: new Date().toISOString(), revokedBy: "ops@akash.network" });
      affiliateRepository.findByCode.mockResolvedValue(revoked);

      const result = await service.revoke({ code: revoked.code, actor: "someone-else@akash.network" });

      expect(result).toEqual(revoked);
      expect(affiliateRepository.revokeIfActive).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalled();
    });
  });

  describe("findActiveByCode", () => {
    it("normalizes the code before looking up an active affiliate", async () => {
      const { service, affiliateRepository } = setup();
      const active = createAffiliate({ revokedAt: null });
      affiliateRepository.findByCode.mockResolvedValue(active);

      const result = await service.findActiveByCode("MyCode ");

      expect(affiliateRepository.findByCode).toHaveBeenCalledWith("mycode");
      expect(result).toEqual(active);
    });

    it("returns undefined for a revoked affiliate", async () => {
      const { service, affiliateRepository } = setup();
      affiliateRepository.findByCode.mockResolvedValue(createAffiliate({ revokedAt: new Date().toISOString() }));

      await expect(service.findActiveByCode("code")).resolves.toBeUndefined();
    });

    it("returns undefined for a malformed code without reaching the repository", async () => {
      const { service, affiliateRepository } = setup();

      await expect(service.findActiveByCode("a")).resolves.toBeUndefined();
      expect(affiliateRepository.findByCode).not.toHaveBeenCalled();
    });
  });

  describe("findActiveByUserId", () => {
    it("returns an active affiliate for the user", async () => {
      const { service, affiliateRepository } = setup();
      const active = createAffiliate({ revokedAt: null });
      affiliateRepository.findByUserId.mockResolvedValue(active);

      await expect(service.findActiveByUserId(active.userId)).resolves.toEqual(active);
    });

    it("returns undefined when the user's affiliate was revoked", async () => {
      const { service, affiliateRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(createAffiliate({ revokedAt: new Date().toISOString() }));

      await expect(service.findActiveByUserId("some-user-id")).resolves.toBeUndefined();
    });
  });

  describe("getProfile", () => {
    it("returns null for a user who has never been an affiliate", async () => {
      const { service, affiliateRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(undefined);

      await expect(service.getProfile("some-user-id")).resolves.toBeNull();
    });

    it("returns null for a revoked affiliate", async () => {
      const { service, affiliateRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(createAffiliate({ revokedAt: new Date().toISOString() }));

      await expect(service.getProfile("some-user-id")).resolves.toBeNull();
    });

    it("returns the code and fixed commission terms for an active affiliate", async () => {
      const active = createAffiliate({ code: "friendcode", revokedAt: null });
      const { service, affiliateRepository } = setup({ billingConfig: { REFERRAL_TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT: 5_000_000 } });
      affiliateRepository.findByUserId.mockResolvedValue(active);

      const profile = await service.getProfile(active.userId);

      expect(profile).toMatchObject({
        code: "friendcode",
        terms: { commissionPercent: 5, commissionMonths: 3, referralTrialCreditsUsd: 5 }
      });
    });

    it("converts the referral trial allowance from micro-denom to usd", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository } = setup({ billingConfig: { REFERRAL_TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT: 7_500_000 } });
      affiliateRepository.findByUserId.mockResolvedValue(active);

      const profile = await service.getProfile(active.userId);

      expect(profile?.terms.referralTrialCreditsUsd).toBe(7.5);
    });

    it("states the hold length in whole days, rounding a partial day up", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository } = setup({ billingConfig: { AFFILIATE_COMMISSION_HOLD_SECONDS: 86_401 } });
      affiliateRepository.findByUserId.mockResolvedValue(active);

      const profile = await service.getProfile(active.userId);

      expect(profile?.terms.commissionHoldDays).toBe(2);
    });

    it("converts the first-payment bonus terms from cents to usd", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository } = setup({
        billingConfig: {
          AFFILIATE_FIRST_PURCHASE_BONUS_AMOUNT: 550,
          AFFILIATE_FIRST_PURCHASE_BONUS_MIN_PAYMENT_AMOUNT: 2500,
          AFFILIATE_FIRST_PURCHASE_BONUS_MIN_USAGE_AMOUNT: 3000
        }
      });
      affiliateRepository.findByUserId.mockResolvedValue(active);

      const profile = await service.getProfile(active.userId);

      expect(profile?.terms).toMatchObject({ firstPurchaseBonusUsd: 5.5, firstPurchaseBonusMinPaymentUsd: 25, firstPurchaseBonusMinUsageUsd: 30 });
    });

    it("marks a bonus commission as a first-payment bonus and the others as commission", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(active);
      stripeTransactionRepository.findAffiliateCommissions.mockResolvedValue([
        createCommissionEntry({ id: "bonus", status: "succeeded", affiliateBonus: true }),
        createCommissionEntry({ id: "regular", status: "succeeded", affiliateBonus: false })
      ]);

      const profile = await service.getProfile(active.userId);

      expect(profile?.commissions.map(({ id, kind }) => ({ id, kind }))).toEqual([
        { id: "bonus", kind: "first_payment_bonus" },
        { id: "regular", kind: "commission" }
      ]);
    });

    it("counts signups and paying users from the referral repository for the affiliate's own id", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, referralRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(active);
      referralRepository.countByAffiliate.mockResolvedValue(9);
      referralRepository.countPayingByAffiliate.mockResolvedValue(4);

      const profile = await service.getProfile(active.userId);

      expect(referralRepository.countByAffiliate).toHaveBeenCalledWith(active.id);
      expect(referralRepository.countPayingByAffiliate).toHaveBeenCalledWith(active.id);
      expect(profile?.stats).toMatchObject({ signups: 9, payingUsers: 4 });
    });

    it("converts the total and month-to-date net commission sums from cents to usd for the affiliate's user id", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(active);
      stripeTransactionRepository.sumAffiliateCommissionNet.mockImplementation(async (_userId, since) => (since ? 450 : 1250));

      const profile = await service.getProfile(active.userId);

      expect(stripeTransactionRepository.sumAffiliateCommissionNet).toHaveBeenCalledWith(active.userId);
      expect(stripeTransactionRepository.sumAffiliateCommissionNet).toHaveBeenCalledWith(active.userId, expect.any(Date));
      expect(profile?.stats).toMatchObject({ totalCommissionUsd: 12.5, monthCommissionUsd: 4.5 });
    });

    it("passes the first instant of the current UTC month as the month boundary", async () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      vi.setSystemTime(new Date("2024-06-15T18:30:00Z"));
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(active);

      await service.getProfile(active.userId);

      expect(stripeTransactionRepository.sumAffiliateCommissionNet).toHaveBeenCalledWith(active.userId, new Date("2024-06-01T00:00:00.000Z"));
    });

    it("maps each commission row to its gross and reversed usd amounts without the referred user's identity", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(active);
      const commission = createCommissionEntry({
        id: "commission-1",
        status: "succeeded",
        createdAt: new Date("2024-06-10T12:00:00Z"),
        amount: 500,
        amountRefunded: 150,
        creditedAt: new Date("2024-07-10T12:00:00Z"),
        paymentAmount: 10000
      });
      stripeTransactionRepository.findAffiliateCommissions.mockResolvedValue([commission]);

      const profile = await service.getProfile(active.userId);

      expect(stripeTransactionRepository.findAffiliateCommissions).toHaveBeenCalledWith(active.userId);
      expect(profile?.commissions).toEqual([
        {
          id: "commission-1",
          kind: "commission",
          createdAt: "2024-06-10T12:00:00.000Z",
          amountUsd: 5,
          reversedUsd: 1.5,
          status: "credited",
          releasesAt: null,
          creditedAt: "2024-07-10T12:00:00.000Z",
          paymentUsd: 100
        }
      ]);
    });

    it("labels canceled and fully reversed commissions and leaves their dates and missing payment empty", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(active);
      stripeTransactionRepository.findAffiliateCommissions.mockResolvedValue([
        createCommissionEntry({ status: "canceled", paymentAmount: null }),
        createCommissionEntry({ status: "refunded", paymentAmount: null })
      ]);

      const profile = await service.getProfile(active.userId);

      expect(profile?.commissions).toMatchObject([
        { status: "canceled", releasesAt: null, creditedAt: null, paymentUsd: null },
        { status: "reversed", releasesAt: null, creditedAt: null, paymentUsd: null }
      ]);
    });

    it("leaves out a commission row in a status a commission never takes", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(active);
      stripeTransactionRepository.findAffiliateCommissions.mockResolvedValue([createCommissionEntry({ status: "failed" })]);

      const profile = await service.getProfile(active.userId);

      expect(profile?.commissions).toEqual([]);
    });

    it("dates a held commission's release the hold length after it was recorded", async () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      vi.setSystemTime(new Date("2024-06-15T00:00:00Z"));
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup({ billingConfig: { AFFILIATE_COMMISSION_HOLD_SECONDS: 86_400 } });
      affiliateRepository.findByUserId.mockResolvedValue(active);
      stripeTransactionRepository.findAffiliateCommissions.mockResolvedValue([
        createCommissionEntry({ status: "pending", createdAt: new Date("2024-06-14T12:00:00Z") })
      ]);

      const profile = await service.getProfile(active.userId);

      expect(profile?.commissions).toMatchObject([{ status: "on_hold", releasesAt: "2024-06-15T12:00:00.000Z" }]);
    });

    it("gives a held commission whose release date has passed no release date", async () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      vi.setSystemTime(new Date("2024-06-15T12:00:00Z"));
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup({ billingConfig: { AFFILIATE_COMMISSION_HOLD_SECONDS: 86_400 } });
      affiliateRepository.findByUserId.mockResolvedValue(active);
      stripeTransactionRepository.findAffiliateCommissions.mockResolvedValue([
        createCommissionEntry({ status: "pending", createdAt: new Date("2024-06-14T12:00:00Z") })
      ]);

      const profile = await service.getProfile(active.userId);

      expect(profile?.commissions).toMatchObject([{ status: "on_hold", releasesAt: null }]);
    });

    it("converts the credited net sum from cents to usd for the affiliate's user id", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(active);
      stripeTransactionRepository.sumCreditedAffiliateCommissionNet.mockResolvedValue(1050);

      const profile = await service.getProfile(active.userId);

      expect(stripeTransactionRepository.sumCreditedAffiliateCommissionNet).toHaveBeenCalledWith(active.userId);
      expect(profile?.stats.creditedUsd).toBe(10.5);
    });

    it("sums what is on hold net of refunds and picks the earliest release still ahead, skipping held commissions past their date", async () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      vi.setSystemTime(new Date("2024-06-15T00:00:00Z"));
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup({ billingConfig: { AFFILIATE_COMMISSION_HOLD_SECONDS: 86_400 } });
      affiliateRepository.findByUserId.mockResolvedValue(active);
      stripeTransactionRepository.findHeldAffiliateCommissions.mockResolvedValue([
        generateDatabaseStripeTransaction({ status: "pending", createdAt: new Date("2024-06-13T00:00:00Z"), amount: 300, amountRefunded: 0 }),
        generateDatabaseStripeTransaction({ status: "pending", createdAt: new Date("2024-06-14T06:00:00Z"), amount: 1100, amountRefunded: 100 }),
        generateDatabaseStripeTransaction({ status: "pending", createdAt: new Date("2024-06-14T18:00:00Z"), amount: 500, amountRefunded: 0 })
      ]);

      const profile = await service.getProfile(active.userId);

      expect(stripeTransactionRepository.findHeldAffiliateCommissions).toHaveBeenCalledWith(active.userId);
      expect(profile?.stats).toMatchObject({ onHoldUsd: 18, nextRelease: { releasesAt: "2024-06-15T06:00:00.000Z", amountUsd: 10 } });
    });

    it("has no next release when every held commission is past its release date", async () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      vi.setSystemTime(new Date("2024-06-15T00:00:00Z"));
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup({ billingConfig: { AFFILIATE_COMMISSION_HOLD_SECONDS: 86_400 } });
      affiliateRepository.findByUserId.mockResolvedValue(active);
      stripeTransactionRepository.findHeldAffiliateCommissions.mockResolvedValue([
        generateDatabaseStripeTransaction({ status: "pending", createdAt: new Date("2024-06-14T00:00:00Z"), amount: 300, amountRefunded: 0 })
      ]);

      const profile = await service.getProfile(active.userId);

      expect(profile?.stats).toMatchObject({ onHoldUsd: 3, nextRelease: null });
    });

    it("returns an empty commissions list when the affiliate has none", async () => {
      const active = createAffiliate({ revokedAt: null });
      const { service, affiliateRepository, stripeTransactionRepository } = setup();
      affiliateRepository.findByUserId.mockResolvedValue(active);
      stripeTransactionRepository.findAffiliateCommissions.mockResolvedValue([]);

      const profile = await service.getProfile(active.userId);

      expect(profile?.commissions).toEqual([]);
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: AffiliateService.name });
  });

  function createCommissionEntry(overrides: Partial<AffiliateCommissionEntry> = {}): AffiliateCommissionEntry {
    return { ...generateDatabaseStripeTransaction({ type: "affiliate_commission" }), creditedAt: null, paymentAmount: 10000, ...overrides };
  }

  function createUniqueViolation(constraintName: string) {
    const driverError = Object.assign(Object.create(PostgresError.prototype), {
      name: "PostgresError",
      code: "23505",
      constraint_name: constraintName,
      message: `duplicate key value violates unique constraint "${constraintName}"`
    });

    return new Error("Failed query: insert into affiliates", { cause: driverError });
  }

  function setup(input: { billingConfig?: Partial<BillingConfig> } = {}) {
    const created = createAffiliate();
    const affiliateRepository = mock<AffiliateRepository>();
    affiliateRepository.findByUserId.mockResolvedValue(undefined);
    affiliateRepository.findByCode.mockResolvedValue(undefined);
    affiliateRepository.create.mockResolvedValue(created);
    affiliateRepository.revokeIfActive.mockResolvedValue(created);
    affiliateRepository.reapproveIfRevoked.mockResolvedValue(created);
    const referralRepository = mock<ReferralRepository>();
    referralRepository.countByAffiliate.mockResolvedValue(0);
    referralRepository.countPayingByAffiliate.mockResolvedValue(0);
    const stripeTransactionRepository = mock<StripeTransactionRepository>();
    stripeTransactionRepository.sumAffiliateCommissionNet.mockResolvedValue(0);
    stripeTransactionRepository.findAffiliateCommissions.mockResolvedValue([]);
    stripeTransactionRepository.sumCreditedAffiliateCommissionNet.mockResolvedValue(0);
    stripeTransactionRepository.findHeldAffiliateCommissions.mockResolvedValue([]);
    const userRepository = mock<UserRepository>();
    userRepository.findById.mockImplementation(async id => createUser({ id }));
    const billingConfig = mock<BillingConfig>({
      REFERRAL_TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT: 5_000_000,
      AFFILIATE_COMMISSION_HOLD_SECONDS: 2_592_000,
      AFFILIATE_FIRST_PURCHASE_BONUS_AMOUNT: 500,
      AFFILIATE_FIRST_PURCHASE_BONUS_MIN_PAYMENT_AMOUNT: 2000,
      AFFILIATE_FIRST_PURCHASE_BONUS_MIN_USAGE_AMOUNT: 2000,
      ...input.billingConfig
    });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new AffiliateService(affiliateRepository, referralRepository, stripeTransactionRepository, userRepository, billingConfig, createLogger);

    return { service, affiliateRepository, referralRepository, stripeTransactionRepository, userRepository, billingConfig, logger, createLogger, created };
  }
});
