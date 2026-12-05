import { mock } from "@akashnetwork/dev-config/test/mock";
import { createMongoAbility } from "@casl/ability";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";
import { container } from "tsyringe";

import { AbilityService } from "@src/auth/services/ability/ability.service";
import type { AuthService } from "@src/auth/services/auth.service";
import { centsToUsd } from "@src/billing/lib/currency/currency";
import { UserWalletRepository, type WalletSettingOutput, WalletSettingRepository } from "@src/billing/repositories";
import type { PayerService } from "@src/billing/services/payer/payer.service";
import type { PaymentMethodService } from "@src/billing/services/payment-method/payment-method.service";
import { type PaymentMethod } from "@src/billing/services/payment-method/payment-method.service";
import type { WalletReloadJobService } from "@src/billing/services/wallet-reload-job/wallet-reload-job.service";
import { TxService } from "@src/core";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { OrganizationContextResolver } from "@src/organization/services/organization-context/organization-context.resolver";
import { WalletSettingService } from "./wallet-settings.service";

import { fileIntoPersonalOrganization } from "@test/seeders/db/organization.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { seedWalletSetting } from "@test/seeders/db/wallet-setting.seeder";
import { createOrganization } from "@test/seeders/organization.seeder";
import { generatePaymentMethod } from "@test/seeders/payment-method.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createOrganizationWallet, createUserWallet } from "@test/seeders/user-wallet.seeder";
import { generateWalletSetting } from "@test/seeders/wallet-setting.seeder";

describe(WalletSettingService.name, () => {
  describe("getWalletSetting", () => {
    it("returns wallet setting when found", async () => {
      const { user, userWallet, publicSetting, walletSettingRepository, service } = setup();

      const result = await service.getWalletSetting(user.id);

      expect(result).toEqual(publicSetting);
      expect(walletSettingRepository.findOneBy).toHaveBeenCalledWith({ walletId: userWallet.id });
    });

    it("returns undefined when wallet setting not found", async () => {
      const { user, userWallet, walletSettingRepository, service } = setup();
      walletSettingRepository.findOneBy.mockResolvedValue(undefined);

      const result = await service.getWalletSetting(user.id);

      expect(result).toBeUndefined();
      expect(walletSettingRepository.findOneBy).toHaveBeenCalledWith({ walletId: userWallet.id });
    });
  });

  describe("upsertWalletSetting", () => {
    it("updates existing wallet setting", async () => {
      const { user, userWallet, publicSetting, walletSetting, walletSettingRepository, service } = setup();
      const updatedSetting = generateWalletSetting({
        ...walletSetting,
        autoReloadEnabled: false
      });
      walletSettingRepository.findOneByAndLock.mockResolvedValue(walletSetting);
      walletSettingRepository.updateById.mockResolvedValue(updatedSetting as any);

      const result = await service.upsertWalletSetting(user.id, {
        autoReloadEnabled: false
      });

      expect(result).toEqual(toPublicSetting(updatedSetting));
      expect(walletSettingRepository.findOneByAndLock).toHaveBeenCalledWith({ walletId: userWallet.id });
      expect(walletSettingRepository.updateById).toHaveBeenCalledWith(publicSetting.id, { autoReloadEnabled: false }, { returning: true });
    });

    it("creates new wallet setting when not exists", async () => {
      const { user, userWalletRepository, userWallet, walletSettingRepository, walletReloadJobService, jobId, service } = setup();
      const newSetting = generateWalletSetting({
        userId: user.id,
        walletId: userWallet.id,
        autoReloadEnabled: true
      });
      walletSettingRepository.findOneByAndLock.mockResolvedValue(undefined);
      walletSettingRepository.createUnlessExists.mockResolvedValue(newSetting);
      walletReloadJobService.scheduleForWalletSetting.mockResolvedValue(jobId);

      const result = await service.upsertWalletSetting(user.id, {
        autoReloadEnabled: true
      });

      expect(result).toEqual(toPublicSetting(newSetting));
      expect(walletSettingRepository.findOneByAndLock).toHaveBeenCalledWith({ walletId: userWallet.id });
      expect(userWalletRepository.findOneUsedBy).toHaveBeenCalledWith(user.id);
      expect(walletSettingRepository.createUnlessExists).toHaveBeenCalledWith({
        userId: user.id,
        walletId: userWallet.id,
        autoReloadEnabled: true
      });
      expect(walletReloadJobService.scheduleForWalletSetting).toHaveBeenCalledWith(
        expect.objectContaining({
          id: newSetting.id,
          userId: user.id
        }),
        { withCleanup: true }
      );
    });

    it("retries the update in case of a race condition", async () => {
      const { user, userWalletRepository, userWallet, walletSettingRepository, service } = setup();
      const newSetting = generateWalletSetting({ userId: user.id, walletId: userWallet.id });
      walletSettingRepository.findOneByAndLock.mockResolvedValueOnce(undefined).mockResolvedValueOnce(newSetting);
      walletSettingRepository.updateById.mockResolvedValue(newSetting as any);
      walletSettingRepository.createUnlessExists.mockResolvedValue(undefined);

      const result = await service.upsertWalletSetting(user.id, {
        autoReloadEnabled: true
      });

      expect(result).toEqual(toPublicSetting(newSetting));
      expect(walletSettingRepository.findOneByAndLock).toHaveBeenCalledWith({ walletId: userWallet.id });
      expect(userWalletRepository.findOneUsedBy).toHaveBeenCalledWith(user.id);
      expect(walletSettingRepository.createUnlessExists).toHaveBeenCalledWith({
        userId: user.id,
        walletId: userWallet.id,
        autoReloadEnabled: true
      });
    });

    it("updates existing setting when enabled is true", async () => {
      const { user, walletSetting, walletSettingRepository, walletReloadJobService, jobId, service } = setup();
      const existingSetting = { ...walletSetting, autoReloadEnabled: false };
      const updatedSetting = generateWalletSetting({
        userId: user.id,
        autoReloadEnabled: true
      });
      walletSettingRepository.findOneByAndLock.mockResolvedValue(existingSetting);
      walletSettingRepository.updateById.mockResolvedValue(updatedSetting as any);
      walletReloadJobService.scheduleForWalletSetting.mockResolvedValue(jobId);

      const result = await service.upsertWalletSetting(user.id, {
        autoReloadEnabled: true
      });

      expect(result).toEqual(toPublicSetting(updatedSetting));
      expect(walletSettingRepository.updateById).toHaveBeenCalledWith(
        existingSetting.id,
        {
          autoReloadEnabled: true
        },
        { returning: true }
      );
      expect(walletReloadJobService.scheduleForWalletSetting).toHaveBeenCalledWith(
        expect.objectContaining({
          id: updatedSetting.id,
          userId: user.id
        }),
        { withCleanup: true }
      );
    });

    it("schedules an immediate check when reload values change while enabled", async () => {
      const { user, walletSetting, walletSettingRepository, walletReloadJobService, jobId, service } = setup();
      const enabledPrev = { ...walletSetting, autoReloadEnabled: true, autoReloadThreshold: 2000, autoReloadAmount: 10000 };
      const updated = { ...enabledPrev, autoReloadThreshold: 3000 };
      walletSettingRepository.findOneByAndLock.mockResolvedValue(enabledPrev);
      walletSettingRepository.updateById.mockResolvedValue(updated as any);
      walletReloadJobService.scheduleForWalletSetting.mockResolvedValue(jobId);

      await service.upsertWalletSetting(user.id, { autoReloadThreshold: 30 });

      expect(walletReloadJobService.scheduleForWalletSetting).toHaveBeenCalledWith(expect.objectContaining({ id: updated.id, userId: user.id }), {
        withCleanup: true
      });
    });

    it("does not schedule a check when reload values are unchanged while enabled", async () => {
      const { user, walletSetting, walletSettingRepository, walletReloadJobService, service } = setup();
      const enabledSetting = { ...walletSetting, autoReloadEnabled: true, autoReloadThreshold: 2000, autoReloadAmount: 10000 };
      walletSettingRepository.findOneByAndLock.mockResolvedValue(enabledSetting);
      walletSettingRepository.updateById.mockResolvedValue(enabledSetting as any);

      await service.upsertWalletSetting(user.id, { autoReloadEnabled: true });

      expect(walletReloadJobService.scheduleForWalletSetting).not.toHaveBeenCalled();
    });

    it("stores the requested mode on create", async () => {
      const { user, userWallet, walletSettingRepository, walletReloadJobService, jobId, service } = setup();
      const newSetting = generateWalletSetting({ userId: user.id, walletId: userWallet.id, autoReloadEnabled: true, autoReloadMode: "threshold" });
      walletSettingRepository.findOneByAndLock.mockResolvedValue(undefined);
      walletSettingRepository.createUnlessExists.mockResolvedValue(newSetting);
      walletReloadJobService.scheduleForWalletSetting.mockResolvedValue(jobId);

      const result = await service.upsertWalletSetting(user.id, { autoReloadEnabled: true, autoReloadMode: "threshold", autoReloadThreshold: 20 });

      expect(walletSettingRepository.createUnlessExists).toHaveBeenCalledWith({
        userId: user.id,
        walletId: userWallet.id,
        autoReloadEnabled: true,
        autoReloadMode: "threshold",
        autoReloadThreshold: 2000
      });
      expect(result.autoReloadMode).toBe("threshold");
    });

    it("leaves the stored mode untouched when the update omits it", async () => {
      const { user, walletSetting, walletSettingRepository, service } = setup();
      const predictionSetting = { ...walletSetting, autoReloadEnabled: false, autoReloadMode: "prediction" as const };
      walletSettingRepository.findOneByAndLock.mockResolvedValue(predictionSetting);
      walletSettingRepository.updateById.mockResolvedValue({ ...predictionSetting, autoReloadEnabled: true } as any);

      const result = await service.upsertWalletSetting(user.id, { autoReloadEnabled: true });

      expect(walletSettingRepository.updateById).toHaveBeenCalledWith(predictionSetting.id, { autoReloadEnabled: true }, { returning: true });
      expect(result.autoReloadMode).toBe("prediction");
    });

    it("schedules an immediate check when the mode changes while enabled", async () => {
      const { user, walletSetting, walletSettingRepository, walletReloadJobService, jobId, service } = setup();
      const enabledPrev = { ...walletSetting, autoReloadEnabled: true, autoReloadMode: "prediction" as const };
      const updated = { ...enabledPrev, autoReloadMode: "threshold" as const };
      walletSettingRepository.findOneByAndLock.mockResolvedValue(enabledPrev);
      walletSettingRepository.updateById.mockResolvedValue(updated as any);
      walletReloadJobService.scheduleForWalletSetting.mockResolvedValue(jobId);

      await service.upsertWalletSetting(user.id, { autoReloadMode: "threshold" });

      expect(walletReloadJobService.scheduleForWalletSetting).toHaveBeenCalledWith(expect.objectContaining({ id: updated.id, userId: user.id }), {
        withCleanup: true
      });
    });

    it("persists reload amounts as integer cents and returns them in dollars", async () => {
      const { user, walletSetting, walletSettingRepository, walletReloadJobService, jobId, service } = setup();
      const existingSetting = { ...walletSetting, autoReloadEnabled: true };
      walletSettingRepository.findOneByAndLock.mockResolvedValue(existingSetting);
      walletSettingRepository.updateById.mockResolvedValue({ ...existingSetting, autoReloadThreshold: 2500, autoReloadAmount: 15000 } as any);
      walletReloadJobService.scheduleForWalletSetting.mockResolvedValue(jobId);

      const result = await service.upsertWalletSetting(user.id, { autoReloadThreshold: 25, autoReloadAmount: 150 });

      expect(walletSettingRepository.updateById).toHaveBeenCalledWith(
        existingSetting.id,
        { autoReloadThreshold: 2500, autoReloadAmount: 15000 },
        { returning: true }
      );
      expect(result.autoReloadThreshold).toBe(25);
      expect(result.autoReloadAmount).toBe(150);
    });

    it("throws when enabling without a default payment method", async () => {
      const { user, walletSetting, walletSettingRepository, paymentMethodService, service } = setup();
      walletSettingRepository.findOneByAndLock.mockResolvedValue({ ...walletSetting, autoReloadEnabled: false });
      paymentMethodService.getDefaultPaymentMethod.mockResolvedValue(undefined);

      await expect(() => service.upsertWalletSetting(user.id, { autoReloadEnabled: true })).rejects.toThrow(
        "Default payment method is required to enable automatic wallet balance reload"
      );
    });

    it("throws 404 when user wallet not found during create", async () => {
      const { user, userWalletRepository, walletSettingRepository, service } = setup();
      walletSettingRepository.findOneByAndLock.mockResolvedValue(undefined);
      userWalletRepository.findOneUsedBy.mockResolvedValue(undefined);

      await expect(() =>
        service.upsertWalletSetting(user.id, {
          autoReloadEnabled: true
        })
      ).rejects.toThrow("UserWallet Not Found");
    });

    it("saves auto reload for a team's wallet, checked against the team's default card", async () => {
      const { user, userWalletRepository, walletSettingRepository, paymentMethodService, payerService, service } = setup();
      const teamWallet = createOrganizationWallet();
      const team = createOrganization({ id: teamWallet.organizationId!, type: "team", stripeCustomerId: "cus_team" });
      const teamPayer = { user, organizationId: team.id, team, stripeCustomerId: "cus_team" };
      payerService.getCurrentPayer.mockResolvedValue(teamPayer);
      walletSettingRepository.findOneByAndLock.mockResolvedValue(undefined);
      userWalletRepository.findOneUsedBy.mockResolvedValue(teamWallet);
      walletSettingRepository.createUnlessExists.mockResolvedValue(
        generateWalletSetting({ userId: user.id, walletId: teamWallet.id, autoReloadEnabled: true })
      );

      await service.upsertWalletSetting(user.id, { autoReloadEnabled: true });

      expect(paymentMethodService.getDefaultPaymentMethod).toHaveBeenCalledWith(teamPayer, expect.anything());
      expect(walletSettingRepository.createUnlessExists).toHaveBeenCalledWith(expect.objectContaining({ userId: user.id, walletId: teamWallet.id }));
    });

    describe("when two saves overlap", () => {
      it("turns Auto Recharge on once for an existing setting", async () => {
        const { user, walletReloadJobService, analyticsService, service, inRequest } = await setupPersisted({ settingExists: true });

        await Promise.all([
          inRequest(() => service.upsertWalletSetting(user.id, { autoReloadEnabled: true })),
          inRequest(() => service.upsertWalletSetting(user.id, { autoReloadEnabled: true }))
        ]);

        expect(analyticsService.track).toHaveBeenCalledTimes(1);
        expect(analyticsService.track).toHaveBeenCalledWith(user.id, "auto_recharge_enabled", expect.anything());
        expect(walletReloadJobService.scheduleForWalletSetting).toHaveBeenCalledTimes(1);
      });

      it("turns Auto Recharge on once for a first setting", async () => {
        const { user, walletReloadJobService, analyticsService, service, inRequest } = await setupPersisted({ settingExists: false });

        const saved = await Promise.all([
          inRequest(() => service.upsertWalletSetting(user.id, { autoReloadEnabled: true })),
          inRequest(() => service.upsertWalletSetting(user.id, { autoReloadEnabled: true }))
        ]);

        expect(saved.map(setting => setting.autoReloadEnabled)).toEqual([true, true]);
        expect(analyticsService.track).toHaveBeenCalledTimes(1);
        expect(walletReloadJobService.scheduleForWalletSetting).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("deleteWalletSetting", () => {
    it("deletes wallet setting", async () => {
      const { user, walletSetting, walletSettingRepository, service } = setup();
      walletSettingRepository.deleteBy.mockResolvedValue(undefined);

      await service.deleteWalletSetting(user.id);

      expect(walletSettingRepository.deleteBy).toHaveBeenCalledWith({ id: walletSetting.id });
    });
  });

  describe("disableAutoReload", () => {
    it("disables auto reload, cancels the pending reload job, and schedules a credits-low check", async () => {
      const { user, walletSettingRepository, walletReloadJobService, service } = setup();
      const enabledSetting = generateWalletSetting({ userId: user.id, autoReloadEnabled: true });
      walletSettingRepository.findOneBy.mockResolvedValue(enabledSetting);

      await service.disableAutoReload(user.id);

      expect(walletSettingRepository.updateById).toHaveBeenCalledWith(enabledSetting.id, { autoReloadEnabled: false });
      expect(walletReloadJobService.cancelReloadCheck).toHaveBeenCalledWith({ userId: user.id });
      expect(walletReloadJobService.scheduleCreditsLowCheck).toHaveBeenCalledWith({ userId: user.id }, { withCleanup: true });
    });

    it("does nothing when auto reload is already disabled", async () => {
      const { user, walletSettingRepository, walletReloadJobService, service } = setup();
      walletSettingRepository.findOneBy.mockResolvedValue(generateWalletSetting({ userId: user.id, autoReloadEnabled: false }));

      await service.disableAutoReload(user.id);

      expect(walletSettingRepository.updateById).not.toHaveBeenCalled();
      expect(walletReloadJobService.cancelReloadCheck).not.toHaveBeenCalled();
    });

    it("does nothing when the user has no wallet settings", async () => {
      const { user, walletSettingRepository, walletReloadJobService, service } = setup();
      walletSettingRepository.findOneBy.mockResolvedValue(undefined);

      await service.disableAutoReload(user.id);

      expect(walletSettingRepository.updateById).not.toHaveBeenCalled();
      expect(walletReloadJobService.cancelReloadCheck).not.toHaveBeenCalled();
    });
  });

  function setup() {
    const user = createUser();
    const userWithStripe = { ...user, stripeCustomerId: faker.string.uuid() };
    const userWallet = createUserWallet({ userId: user.id });
    const walletSettingRepository = mock<WalletSettingRepository>();
    walletSettingRepository.accessibleBy.mockReturnValue(walletSettingRepository);
    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.findOneUsedBy.mockResolvedValue(userWallet);
    const payerService = mock<PayerService>();
    payerService.getCurrentPayer.mockResolvedValue({ user: userWithStripe, stripeCustomerId: userWithStripe.stripeCustomerId });
    const paymentMethod = { ...generatePaymentMethod(), validated: true };
    const paymentMethodService = mock<PaymentMethodService>({
      getDefaultPaymentMethod: vi.fn().mockResolvedValue(paymentMethod as PaymentMethod)
    });
    const walletSetting = generateWalletSetting({ userId: user.id });
    walletSettingRepository.findOneBy.mockResolvedValue(walletSetting);
    walletSettingRepository.findOneByAndLock.mockResolvedValue(walletSetting);
    const ability = createMongoAbility();
    const authService = mock<AuthService>({
      currentUser: user,
      ability
    });
    const jobId = faker.string.uuid();
    const walletReloadJobService = mock<WalletReloadJobService>({
      scheduleForWalletSetting: vi.fn().mockResolvedValue(jobId)
    });
    walletReloadJobService.targetOf.mockImplementation(async setting => (setting.userId ? { userId: setting.userId } : { walletId: setting.walletId }));
    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async cb => await cb());
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const service = new WalletSettingService(
      walletSettingRepository,
      userWalletRepository,
      payerService,
      paymentMethodService,
      authService,
      walletReloadJobService,
      mock<AnalyticsService>(),
      txService,
      createLogger
    );

    return {
      user: userWithStripe,
      userWallet,
      walletSetting,
      publicSetting: toPublicSetting(walletSetting),
      walletSettingRepository,
      userWalletRepository,
      payerService,
      paymentMethodService,
      authService,
      walletReloadJobService,
      jobId,
      service
    };
  }

  async function setupPersisted(input: { settingExists: boolean }) {
    const { user, wallet } = await seedUserWithWallet({ user: { stripeCustomerId: faker.string.uuid() } });

    if (input.settingExists) {
      await seedWalletSetting({ userId: user.id, walletId: wallet.id, autoReloadEnabled: false });
    }
    await fileIntoPersonalOrganization(user);
    const organizationContext = await container.resolve(OrganizationContextResolver).resolve({ user });
    const executionContextService = container.resolve(ExecutionContextService);
    const inRequest = <T>(run: () => Promise<T>) =>
      executionContextService.runWithContext(async () => {
        executionContextService.set("CURRENT_USER", user);
        executionContextService.set("ORGANIZATION_CONTEXT", organizationContext);
        return await run();
      });
    const authService = mock<AuthService>({ currentUser: user });
    authService.ability = await inRequest(async () => container.resolve(AbilityService).getAbilityFor("REGULAR_USER", user));
    const paymentMethodService = mock<PaymentMethodService>({
      getDefaultPaymentMethod: vi.fn().mockResolvedValue({ ...generatePaymentMethod(), validated: true } as PaymentMethod)
    });
    const walletReloadJobService = mock<WalletReloadJobService>({
      scheduleForWalletSetting: vi.fn(async () => {
        await delay(100);
        return faker.string.uuid();
      })
    });
    const analyticsService = mock<AnalyticsService>();
    const payerService = mock<PayerService>();
    payerService.getCurrentPayer.mockResolvedValue({ user, stripeCustomerId: user.stripeCustomerId });
    const service = new WalletSettingService(
      container.resolve(WalletSettingRepository),
      container.resolve(UserWalletRepository),
      payerService,
      paymentMethodService,
      authService,
      walletReloadJobService,
      analyticsService,
      container.resolve(TxService),
      vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>())
    );

    return { user, walletReloadJobService, analyticsService, service, inRequest };
  }
});

function toPublicSetting(setting: WalletSettingOutput): WalletSettingOutput {
  return {
    ...setting,
    autoReloadThreshold: centsToUsd(setting.autoReloadThreshold),
    autoReloadAmount: centsToUsd(setting.autoReloadAmount)
  };
}
