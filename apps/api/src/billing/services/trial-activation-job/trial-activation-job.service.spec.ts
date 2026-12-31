import { faker } from "@faker-js/faker";
import createError from "http-errors";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { ActivateTrial } from "@src/billing/events/activate-trial";
import { FollowUpTrialActivation } from "@src/billing/events/follow-up-trial-activation";
import type { TrialEligibilityService } from "@src/billing/services/trial-eligibility/trial-eligibility.service";
import type { CreateLogger, JobQueueService } from "@src/core";
import type { AccountStatus } from "@src/user/lib/account-status/account-status";
import type { UserRepository } from "@src/user/repositories";
import type { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import { TrialActivationJobService } from "./trial-activation-job.service";

import { createUser } from "@test/seeders/user.seeder";

describe(TrialActivationJobService.name, () => {
  describe("schedule", () => {
    it("enqueues an ActivateTrial job deduplicated per user", async () => {
      const { service, jobQueueService } = setup();
      const userId = faker.string.uuid();

      await service.schedule(userId);

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.any(ActivateTrial), { singletonKey: `${ActivateTrial.name}.${userId}` });
    });

    it("queues a follow-up of the first attempt, due a minute after the request", async () => {
      vi.useFakeTimers({ now: new Date("2026-12-22T10:00:00.000Z") });
      const { service, jobQueueService } = setup();
      const userId = faker.string.uuid();

      await service.schedule(userId);

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new FollowUpTrialActivation({ userId, requestedAt: "2026-12-22T10:00:00.000Z", attempt: 1 }), {
        singletonKey: `${FollowUpTrialActivation.name}.${userId}`,
        startAfter: 60
      });
      vi.useRealTimers();
    });

    it("keeps the queued activation and logs when the follow-up cannot be queued", async () => {
      const { service, jobQueueService, logger } = setup();
      const followUpError = new Error("Queue FollowUpTrialActivation does not exist");
      jobQueueService.enqueue.mockResolvedValueOnce("activation-job").mockRejectedValueOnce(followUpError);
      const userId = faker.string.uuid();

      await expect(service.schedule(userId)).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalledWith({ event: "FAILED_TO_SCHEDULE_TRIAL_ACTIVATION_FOLLOW_UP", userId, error: followUpError });
    });
  });

  describe("retryOnce", () => {
    it("enqueues an ActivateTrial job that is not retried on its own", async () => {
      const { service, jobQueueService } = setup();
      const userId = faker.string.uuid();

      await service.retryOnce(userId);

      expect(jobQueueService.enqueue.mock.calls).toEqual([[new ActivateTrial({ userId }), { singletonKey: `${ActivateTrial.name}.${userId}`, retryLimit: 0 }]]);
    });
  });

  describe("assertActivated", () => {
    it("returns without scheduling when the wallet is already activated", async () => {
      const { service, jobQueueService } = setup();

      await service.assertActivated({ userId: faker.string.uuid(), activatedAt: new Date() });

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("schedules activation and throws a retriable 409 when the wallet is not activated", async () => {
      const { service, jobQueueService } = setup();
      const userId = faker.string.uuid();

      await expect(service.assertActivated({ userId, activatedAt: null })).rejects.toMatchObject({ status: 409, errorCode: "wallet_provisioning" });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.any(ActivateTrial), { singletonKey: `${ActivateTrial.name}.${userId}` });
    });

    it("refuses a suspended user with account_suspended instead of requesting a trial", async () => {
      const { service, jobQueueService, userRepository } = setup({ accountStatus: "suspended" });
      const userId = faker.string.uuid();

      await expect(service.assertActivated({ userId, activatedAt: null })).rejects.toMatchObject({ status: 403, errorCode: "account_suspended" });
      expect(userRepository.findOneBy).toHaveBeenCalledWith({ id: userId });
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("answers a refused trial with its refusal instead of a retriable 409, and requests no activation", async () => {
      const refusal = createError(400, "Unable to start trial. Please contact support for assistance.");
      const { service, jobQueueService, trialEligibilityService } = setup({ eligibilityError: refusal });
      const userId = faker.string.uuid();

      await expect(service.assertActivated({ userId, activatedAt: null })).rejects.toBe(refusal);
      expect(trialEligibilityService.assertEligible).toHaveBeenCalledWith(userId);
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("refuses a suspended user before asking whether the trial is refused", async () => {
      const { service, trialEligibilityService } = setup({ accountStatus: "suspended" });

      await expect(service.assertActivated({ userId: faker.string.uuid(), activatedAt: null })).rejects.toMatchObject({ status: 403 });
      expect(trialEligibilityService.assertEligible).not.toHaveBeenCalled();
    });

    it("does not ask whether the trial is refused once the wallet is activated", async () => {
      const { service, trialEligibilityService } = setup();

      await service.assertActivated({ userId: faker.string.uuid(), activatedAt: new Date() });

      expect(trialEligibilityService.assertEligible).not.toHaveBeenCalled();
    });

    it("still throws the 409 and logs when the re-enqueue fails", async () => {
      const enqueueError = new Error("queue unavailable");
      const { service, logger } = setup({ enqueueError });
      const userId = faker.string.uuid();

      await expect(service.assertActivated({ userId, activatedAt: null })).rejects.toMatchObject({ status: 409, errorCode: "wallet_provisioning" });
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "FAILED_TO_SCHEDULE_TRIAL_ACTIVATION", userId, error: enqueueError }));
    });
  });

  describe("assertActivatedOrTrialRefused", () => {
    it("returns without asking anything when the wallet is already activated", async () => {
      const { service, jobQueueService, trialEligibilityService, userRepository } = setup();

      await service.assertActivatedOrTrialRefused({ userId: faker.string.uuid(), activatedAt: new Date() });

      expect(userRepository.findOneBy).not.toHaveBeenCalled();
      expect(trialEligibilityService.isRefused).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("schedules activation and throws a retriable 409 while the trial is still on its way", async () => {
      const { service, jobQueueService, trialEligibilityService } = setup();
      const userId = faker.string.uuid();

      await expect(service.assertActivatedOrTrialRefused({ userId, activatedAt: null })).rejects.toMatchObject({
        status: 409,
        message: "Wallet is still being provisioned, please retry shortly",
        errorCode: "wallet_provisioning"
      });
      expect(trialEligibilityService.isRefused).toHaveBeenCalledWith(userId);
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.any(ActivateTrial), { singletonKey: `${ActivateTrial.name}.${userId}` });
    });

    it("lets an account refused its trial through without requesting an activation", async () => {
      const { service, jobQueueService } = setup({ isTrialRefused: true });

      await expect(service.assertActivatedOrTrialRefused({ userId: faker.string.uuid(), activatedAt: null })).resolves.toBeUndefined();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("refuses a suspended user before asking whether the trial is refused", async () => {
      const { service, trialEligibilityService } = setup({ accountStatus: "suspended", isTrialRefused: true });

      await expect(service.assertActivatedOrTrialRefused({ userId: faker.string.uuid(), activatedAt: null })).rejects.toMatchObject({
        status: 403,
        errorCode: "account_suspended"
      });
      expect(trialEligibilityService.isRefused).not.toHaveBeenCalled();
    });

    it("passes on the request to confirm the email address", async () => {
      const emailRequired = createError(403, "Confirm your email address to start your trial.", { errorCode: "email_verification_required" });
      const { service, jobQueueService } = setup({ eligibilityError: emailRequired });

      await expect(service.assertActivatedOrTrialRefused({ userId: faker.string.uuid(), activatedAt: null })).rejects.toBe(emailRequired);
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("still throws the 409 and logs when the re-enqueue fails", async () => {
      const enqueueError = new Error("queue unavailable");
      const { service, logger } = setup({ enqueueError });
      const userId = faker.string.uuid();

      await expect(service.assertActivatedOrTrialRefused({ userId, activatedAt: null })).rejects.toMatchObject({
        status: 409,
        errorCode: "wallet_provisioning"
      });
      expect(logger.error).toHaveBeenCalledWith({ event: "FAILED_TO_SCHEDULE_TRIAL_ACTIVATION", userId, error: enqueueError });
    });
  });

  describe("assertActivatedForSpend", () => {
    it("returns without asking anything when the wallet is already activated", async () => {
      const { service, jobQueueService, trialEligibilityService, userRepository } = setup({ isTrialRefused: true });

      await service.assertActivatedForSpend({ userId: faker.string.uuid(), activatedAt: new Date() });

      expect(userRepository.findOneBy).not.toHaveBeenCalled();
      expect(trialEligibilityService.isRefused).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("schedules activation and throws a retriable 409 while the trial is still on its way", async () => {
      const { service, jobQueueService, trialEligibilityService } = setup();
      const userId = faker.string.uuid();

      await expect(service.assertActivatedForSpend({ userId, activatedAt: null })).rejects.toMatchObject({
        status: 409,
        message: "Wallet is still being provisioned, please retry shortly",
        errorCode: "wallet_provisioning"
      });
      expect(trialEligibilityService.isRefused).toHaveBeenCalledWith(userId);
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.any(ActivateTrial), { singletonKey: `${ActivateTrial.name}.${userId}` });
    });

    it("asks an account refused its trial for credits with a 402, and requests no activation", async () => {
      const { service, jobQueueService } = setup({ isTrialRefused: true });

      await expect(service.assertActivatedForSpend({ userId: faker.string.uuid(), activatedAt: null })).rejects.toMatchObject({
        status: 402,
        message: "A free trial isn't available for this account, so deploying needs credits. Contact support if you think this is a mistake.",
        errorCode: "trial_unavailable"
      });
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("refuses a suspended user before asking whether the trial is refused", async () => {
      const { service, trialEligibilityService } = setup({ accountStatus: "suspended", isTrialRefused: true });

      await expect(service.assertActivatedForSpend({ userId: faker.string.uuid(), activatedAt: null })).rejects.toMatchObject({
        status: 403,
        errorCode: "account_suspended"
      });
      expect(trialEligibilityService.isRefused).not.toHaveBeenCalled();
    });

    it("passes on the request to confirm the email address", async () => {
      const emailRequired = createError(403, "Confirm your email address to start your trial.", { errorCode: "email_verification_required" });
      const { service, jobQueueService } = setup({ eligibilityError: emailRequired });

      await expect(service.assertActivatedForSpend({ userId: faker.string.uuid(), activatedAt: null })).rejects.toBe(emailRequired);
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("still throws the 409 and logs when the re-enqueue fails", async () => {
      const enqueueError = new Error("queue unavailable");
      const { service, logger } = setup({ enqueueError });
      const userId = faker.string.uuid();

      await expect(service.assertActivatedForSpend({ userId, activatedAt: null })).rejects.toMatchObject({
        status: 409,
        errorCode: "wallet_provisioning"
      });
      expect(logger.error).toHaveBeenCalledWith({ event: "FAILED_TO_SCHEDULE_TRIAL_ACTIVATION", userId, error: enqueueError });
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: TrialActivationJobService.name });
  });

  function setup(input?: { enqueueError?: Error; accountStatus?: AccountStatus; eligibilityError?: Error; isTrialRefused?: boolean }) {
    const jobQueueService = mock<JobQueueService>();
    if (input?.enqueueError) {
      jobQueueService.enqueue.mockRejectedValue(input.enqueueError);
    }
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const userRepository = mock<UserRepository>({ findOneBy: vi.fn().mockResolvedValue(createUser({ accountStatus: input?.accountStatus ?? "active" })) });
    const accountStatusGuard = new AccountStatusGuard(userRepository, mock<AccountStatusService>({ findUserReasonOf: vi.fn().mockResolvedValue(null) }));
    const trialEligibilityService = mock<TrialEligibilityService>({
      assertEligible: input?.eligibilityError ? vi.fn().mockRejectedValue(input.eligibilityError) : vi.fn().mockResolvedValue(undefined),
      isRefused: input?.eligibilityError ? vi.fn().mockRejectedValue(input.eligibilityError) : vi.fn().mockResolvedValue(input?.isTrialRefused ?? false)
    });
    const service = new TrialActivationJobService(jobQueueService, accountStatusGuard, trialEligibilityService, createLogger);
    return { service, jobQueueService, logger, createLogger, userRepository, trialEligibilityService };
  }
});
