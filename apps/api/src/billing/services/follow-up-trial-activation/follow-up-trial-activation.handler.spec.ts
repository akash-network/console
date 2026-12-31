import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { FollowUpTrialActivation } from "@src/billing/events/follow-up-trial-activation";
import type { UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import type { TrialActivationJobService } from "@src/billing/services/trial-activation-job/trial-activation-job.service";
import type { CreateLogger } from "@src/core";
import type { UserOutput, UserRepository } from "@src/user/repositories";
import { FollowUpTrialActivationHandler, MAX_TRIAL_ACTIVATION_FOLLOW_UPS } from "./follow-up-trial-activation.handler";

import { createUser } from "@test/seeders/user.seeder";

const NOW = new Date("2026-12-22T10:01:05.000Z");
const REQUESTED_AT = "2026-12-22T10:00:00.000Z";

describe(FollowUpTrialActivationHandler.name, () => {
  it("accepts follow-up jobs, one queued per key, and asks for no permissions", () => {
    const { handler, createLogger } = setup();

    expect(handler.accepts).toBe(FollowUpTrialActivation);
    expect(handler.policy).toBe("short");
    expect(handler.concurrency).toBe(2);
    expect(handler.requiresPermission()).toEqual([]);
    expect(createLogger).toHaveBeenCalledWith({ context: FollowUpTrialActivationHandler.name });
  });

  it("logs how long a user has been waiting, asks for another attempt and follows up again", async () => {
    const { handle, logger, trialActivationJobService, userId } = setup({ attempt: 1 });

    await handle();

    expect(logger.warn).toHaveBeenCalledWith({ event: "TRIAL_ACTIVATION_SLOW", userId, waitingMs: 65_000, followUp: 1 });
    expect(trialActivationJobService.retryOnce).toHaveBeenCalledWith(userId);
    expect(trialActivationJobService.scheduleFollowUp).toHaveBeenCalledWith({ userId, requestedAt: REQUESTED_AT, attempt: 2 });
  });

  it("asks for one last attempt and stops following up after the last follow-up", async () => {
    const { handle, trialActivationJobService, userId } = setup({ attempt: MAX_TRIAL_ACTIVATION_FOLLOW_UPS });

    await handle();

    expect(trialActivationJobService.retryOnce).toHaveBeenCalledWith(userId);
    expect(trialActivationJobService.scheduleFollowUp).not.toHaveBeenCalled();
  });

  it("follows up until the last follow-up", async () => {
    const { handle, trialActivationJobService } = setup({ attempt: MAX_TRIAL_ACTIVATION_FOLLOW_UPS - 1 });

    await handle();

    expect(trialActivationJobService.scheduleFollowUp).toHaveBeenCalledWith(expect.objectContaining({ attempt: MAX_TRIAL_ACTIVATION_FOLLOW_UPS }));
  });

  it.each([
    ["the trial is activated", { activatedAt: new Date() }],
    ["the trial was refused", { user: { trialUnavailableAt: new Date() } }],
    ["the account is suspended", { user: { accountStatus: "suspended" as const } }],
    ["the account is gone", { isUserMissing: true }]
  ])("neither reports nor retries once %s", async (_, input) => {
    const { handle, logger, trialActivationJobService } = setup(input);

    await handle();

    expect(logger.warn).not.toHaveBeenCalled();
    expect(trialActivationJobService.retryOnce).not.toHaveBeenCalled();
    expect(trialActivationJobService.scheduleFollowUp).not.toHaveBeenCalled();
  });

  it("reports a user who has no wallet yet", async () => {
    const { handle, logger, userWalletRepository, userId } = setup({ hasNoWallet: true });

    await handle();

    expect(userWalletRepository.unscoped).toHaveBeenCalledWith("wallet-provisioning");
    expect(userWalletRepository.findOneByUserId).toHaveBeenCalledWith(userId);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_ACTIVATION_SLOW" }));
  });

  function setup(input?: { attempt?: number; activatedAt?: Date; user?: Partial<UserOutput>; isUserMissing?: boolean; hasNoWallet?: boolean }) {
    vi.useFakeTimers({ now: NOW });
    const user = createUser({ accountStatus: "active", trialUnavailableAt: null, ...input?.user });
    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.unscoped.mockReturnValue(userWalletRepository);
    userWalletRepository.findOneByUserId.mockResolvedValue(
      input?.hasNoWallet ? undefined : mock<UserWalletOutput>({ activatedAt: input?.activatedAt ?? null })
    );
    const userRepository = mock<UserRepository>();
    userRepository.findById.mockResolvedValue(input?.isUserMissing ? undefined : user);
    const trialActivationJobService = mock<TrialActivationJobService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const handler = new FollowUpTrialActivationHandler(userWalletRepository, userRepository, trialActivationJobService, createLogger);
    const userId = faker.string.uuid();
    const handle = () => handler.handle({ userId, requestedAt: REQUESTED_AT, attempt: input?.attempt ?? 1, version: 1 });

    return { handler, handle, userId, userWalletRepository, userRepository, trialActivationJobService, logger, createLogger };
  }
});
