import { faker } from "@faker-js/faker";
import { PostgresError } from "postgres";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AuthService } from "@src/auth/services/auth.service";
import { FundDeploymentCommand } from "@src/billing/commands/fund-deployment.command";
import type { UserWalletRepository } from "@src/billing/repositories";
import type { WalletReloadJobService } from "@src/billing/services/wallet-reload-job/wallet-reload-job.service";
import type { DomainEventsService } from "@src/core/services/domain-events/domain-events.service";
import type { DeploymentSettingRepository, DeploymentSettingsOutput } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { DeploymentCloseJobService } from "../deployment-close-job/deployment-close-job.service";
import type { DeploymentConfigService } from "../deployment-config/deployment-config.service";
import type { DrainingDeploymentService } from "../draining-deployment/draining-deployment.service";
import { DeploymentSettingService } from "./deployment-setting.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createLeaseGpuOffer } from "@test/seeders/lease-gpu-offer.seeder";
import { createLeaseGpuReading } from "@test/seeders/lease-gpu-reading.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createOrganizationWallet, createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(DeploymentSettingService.name, () => {
  describe("findByUserIdAndDseq", () => {
    it("returns the stored setting", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const existing = createDeploymentSettingsOutput(params);

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(existing);

      const result = await service.findByUserIdAndDseq(params);

      expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(expect.anything(), "read");
      expect(result).toEqual(expect.objectContaining({ userId: params.userId, dseq: params.dseq }));
    });

    it("publishes none of the stored fields this response does not document, the deployment's name among them", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(
        createDeploymentSettingsOutput({
          ...params,
          name: "web",
          sealedSecrets: "seal",
          detectedGpus: [createLeaseGpuReading()],
          offeredGpus: [createLeaseGpuOffer()],
          closeReason: "other",
          closeReasonDetails: "Moved to a bigger box",
          templateVersionId: faker.string.uuid()
        })
      );

      const result = await service.findByUserIdAndDseq(params);

      expect(result).not.toHaveProperty("name");
      expect(result).not.toHaveProperty("sealedSecrets");
      expect(result).not.toHaveProperty("manifestVersion");
      expect(result).not.toHaveProperty("detectedGpus");
      expect(result).not.toHaveProperty("offeredGpus");
      expect(result).not.toHaveProperty("closeReason");
      expect(result).not.toHaveProperty("closeReasonDetails");
      expect(result).not.toHaveProperty("templateVersionId");
    });

    it("serves why Console closed the deployment, unlike the reason its user gave", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, closed: true, closeReason: "other", consoleCloseReason: "provider_unreachable" })
      );

      const result = await service.findByUserIdAndDseq(params);

      expect(result).toEqual(expect.objectContaining({ consoleCloseReason: "provider_unreachable" }));
      expect(result).not.toHaveProperty("closeReason");
    });

    it("returns undefined and writes no row when nothing is stored for the deployment", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(undefined);

      const result = await service.findByUserIdAndDseq(params);

      expect(result).toBeUndefined();
      expect(deploymentSettingRepository.create).not.toHaveBeenCalled();
    });
  });

  describe("when another member already filed the deployment", () => {
    it("writes the row the deployment was filed under", async () => {
      const { service, deploymentSettingRepository } = setup();
      const filedKey = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const existing = createDeploymentSettingsOutput({ ...filedKey, runtimeLimitHours: null });
      deploymentSettingRepository.findFiledKey.mockResolvedValue({ key: filedKey, isFiled: true });
      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(existing);
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(createDeploymentSettingsOutput({ ...filedKey, runtimeLimitHours: 12 }));

      await service.upsert({ userId: faker.string.uuid(), dseq: filedKey.dseq }, { runtimeLimitHours: 12 });

      expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(expect.anything(), "update");
      expect(deploymentSettingRepository.findOneBy).toHaveBeenCalledWith(filedKey);
      expect(deploymentSettingRepository.applyRuntimeLimit).toHaveBeenCalledWith(expect.objectContaining(filedKey));
      expect(deploymentSettingRepository.refileOrphanUnder).not.toHaveBeenCalled();
    });

    it("passes a filed row whose filer has deleted their account to the caller before writing to it", async () => {
      const { service, deploymentSettingRepository, authService } = setup();
      const caller = createUser();
      authService.currentUser = caller;
      const orphan = { ...createDeploymentSettingsOutput({ runtimeLimitHours: null }), userId: null };
      deploymentSettingRepository.findFiledKey.mockResolvedValue({ key: { userId: null, dseq: orphan.dseq }, isFiled: true });
      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(orphan);
      deploymentSettingRepository.refileOrphanUnder.mockResolvedValue(caller.id);
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(
        createDeploymentSettingsOutput({ userId: caller.id, dseq: orphan.dseq, runtimeLimitHours: 12 })
      );

      await service.upsert({ userId: faker.string.uuid(), dseq: orphan.dseq }, { runtimeLimitHours: 12 });

      expect(deploymentSettingRepository.refileOrphanUnder).toHaveBeenCalledWith(orphan.id, caller.id);
      expect(deploymentSettingRepository.refileOrphanUnder.mock.invocationCallOrder[0]).toBeLessThan(
        deploymentSettingRepository.applyRuntimeLimit.mock.invocationCallOrder[0]
      );
      expect(deploymentSettingRepository.applyRuntimeLimit).toHaveBeenCalledWith(expect.objectContaining({ userId: caller.id, dseq: orphan.dseq }));
    });

    it("writes to the row under whoever took it over first when another writer won the race", async () => {
      const { service, deploymentSettingRepository, authService } = setup();
      authService.currentUser = createUser();
      const winnerId = faker.string.uuid();
      const orphan = { ...createDeploymentSettingsOutput({ runtimeLimitHours: null }), userId: null };
      deploymentSettingRepository.findFiledKey.mockResolvedValue({ key: { userId: null, dseq: orphan.dseq }, isFiled: true });
      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(orphan);
      deploymentSettingRepository.refileOrphanUnder.mockResolvedValue(winnerId);
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(
        createDeploymentSettingsOutput({ userId: winnerId, dseq: orphan.dseq, runtimeLimitHours: 12 })
      );

      await service.upsert({ userId: faker.string.uuid(), dseq: orphan.dseq }, { runtimeLimitHours: 12 });

      expect(deploymentSettingRepository.applyRuntimeLimit).toHaveBeenCalledWith(expect.objectContaining({ userId: winnerId, dseq: orphan.dseq }));
    });

    it("answers 404 and files nothing when the caller cannot reach the filed row", async () => {
      const { service, deploymentSettingRepository } = setup();
      const filedKey = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      deploymentSettingRepository.findFiledKey.mockResolvedValue({ key: filedKey, isFiled: true });
      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(undefined);

      await expect(service.create({ userId: faker.string.uuid(), dseq: filedKey.dseq, runtimeLimitHours: 5 })).rejects.toMatchObject({ status: 404 });

      expect(deploymentSettingRepository.create).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.updateBy).not.toHaveBeenCalled();
    });

    it("estimates funding from the wallet that owns the deployment, not the caller's", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, drainingDeploymentService } = setup();
      const filed = createDeploymentSettingsOutput({ autoTopUpEnabled: true });
      const ownerWallet = createOrganizationWallet();
      deploymentSettingRepository.findFiledKey.mockResolvedValue({ key: { userId: filed.userId, dseq: filed.dseq }, isFiled: true });
      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(filed);
      deploymentSettingRepository.findOwnerWalletId.mockResolvedValue(ownerWallet.id);
      userWalletRepository.findById.mockResolvedValue(ownerWallet);
      drainingDeploymentService.calculateTopUpAmountForDseqAndOwner.mockResolvedValue(42);

      const result = await service.findByUserIdAndDseq({ userId: faker.string.uuid(), dseq: filed.dseq });

      expect(deploymentSettingRepository.findOwnerWalletId).toHaveBeenCalledWith(filed.id);
      expect(drainingDeploymentService.calculateTopUpAmountForDseqAndOwner).toHaveBeenCalledWith(filed.dseq, ownerWallet.address);
      expect(result).toMatchObject({ estimatedTopUpAmount: 42 });
    });

    it("estimates nothing when no wallet owns the deployment", async () => {
      const { service, deploymentSettingRepository, drainingDeploymentService } = setup();
      const filed = createDeploymentSettingsOutput({ autoTopUpEnabled: true });
      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(filed);
      deploymentSettingRepository.findOwnerWalletId.mockResolvedValue(undefined);

      const result = await service.findByUserIdAndDseq({ userId: filed.userId, dseq: filed.dseq });

      expect(drainingDeploymentService.calculateTopUpAmountForDseqAndOwner).not.toHaveBeenCalled();
      expect(result).toMatchObject({ estimatedTopUpAmount: 0 });
    });

    it("reads the row the deployment was filed under", async () => {
      const { service, deploymentSettingRepository } = setup();
      const filedKey = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      deploymentSettingRepository.findFiledKey.mockResolvedValue({ key: filedKey, isFiled: true });
      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(undefined);

      await service.findByUserIdAndDseq({ userId: faker.string.uuid(), dseq: filedKey.dseq });

      expect(deploymentSettingRepository.findOneBy).toHaveBeenCalledWith(filedKey);
    });
  });

  describe("upsert with a runtime limit", () => {
    it("sets a first limit on an unlimited deployment", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const existing = createDeploymentSettingsOutput({ ...params, runtimeLimitHours: null });

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(existing);
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));

      const result = await service.upsert(params, { runtimeLimitHours: 12 });

      expect(deploymentSettingRepository.applyRuntimeLimit).toHaveBeenCalledWith({ ...params, runtimeLimitHours: 12, maxIncrementHours: 48 });
      expect(result).toEqual(expect.objectContaining({ runtimeLimitHours: 12 }));
    });

    it("extends an existing limit", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const existing = createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 });

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(existing);
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 60 }));

      const result = await service.upsert(params, { runtimeLimitHours: 60 });

      expect(deploymentSettingRepository.applyRuntimeLimit).toHaveBeenCalledWith({ ...params, runtimeLimitHours: 60, maxIncrementHours: 48 });
      expect(result).toEqual(expect.objectContaining({ runtimeLimitHours: 60 }));
    });

    it("rejects a first limit above the increment cap", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: null }));

      await expect(service.upsert(params, { runtimeLimitHours: 49 })).rejects.toMatchObject({ status: 400 });
      expect(deploymentSettingRepository.applyRuntimeLimit).not.toHaveBeenCalled();
    });

    it("rejects a decrease", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24 }));

      await expect(service.upsert(params, { runtimeLimitHours: 12 })).rejects.toMatchObject({ status: 400 });
      expect(deploymentSettingRepository.applyRuntimeLimit).not.toHaveBeenCalled();
    });

    it("rejects an unchanged limit", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24 }));

      await expect(service.upsert(params, { runtimeLimitHours: 24 })).rejects.toMatchObject({ status: 400 });
      expect(deploymentSettingRepository.applyRuntimeLimit).not.toHaveBeenCalled();
    });

    it("rejects an extension larger than the increment cap", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24 }));

      await expect(service.upsert(params, { runtimeLimitHours: 73 })).rejects.toMatchObject({ status: 400 });
      expect(deploymentSettingRepository.applyRuntimeLimit).not.toHaveBeenCalled();
    });

    it("rejects a limit change on a closed deployment", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12, closed: true }));

      await expect(service.upsert(params, { runtimeLimitHours: 24 })).rejects.toMatchObject({ status: 400 });
      expect(deploymentSettingRepository.applyRuntimeLimit).not.toHaveBeenCalled();
    });

    it("creates a limited row with auto top-up on when no setting exists yet", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(undefined);
      deploymentSettingRepository.create.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12, autoTopUpEnabled: true }));

      await service.upsert(params, { runtimeLimitHours: 12 });

      expect(deploymentSettingRepository.create).toHaveBeenCalledWith({ ...params, runtimeLimitHours: 12, autoTopUpEnabled: true });
      expect(deploymentSettingRepository.applyRuntimeLimit).not.toHaveBeenCalled();
    });

    it("returns 409 when the guarded update finds no eligible row", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(undefined);

      await expect(service.upsert(params, { runtimeLimitHours: 24 })).rejects.toMatchObject({ status: 409 });
    });

    it("raises the limit against a row created while the first insert was in flight", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const concurrent = createDeploymentSettingsOutput({ ...params, autoTopUpEnabled: true });

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValueOnce(undefined).mockResolvedValueOnce(concurrent);
      deploymentSettingRepository.create.mockRejectedValue(createUniqueViolation());
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue({ ...concurrent, runtimeLimitHours: 12 });

      const result = await service.upsert(params, { runtimeLimitHours: 12 });

      expect(deploymentSettingRepository.applyRuntimeLimit).toHaveBeenCalledWith({ ...params, runtimeLimitHours: 12, maxIncrementHours: 48 });
      expect(result).toEqual(expect.objectContaining({ runtimeLimitHours: 12 }));
    });

    it("patches the row created while the first insert was in flight", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const concurrent = createDeploymentSettingsOutput(params);

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValueOnce(undefined).mockResolvedValueOnce(concurrent);
      deploymentSettingRepository.updateBy.mockResolvedValueOnce(undefined).mockResolvedValueOnce(concurrent as never);
      deploymentSettingRepository.create.mockRejectedValue(createUniqueViolation());

      const result = await service.upsert(params, {});

      expect(deploymentSettingRepository.create).toHaveBeenCalledTimes(1);
      expect(result).toEqual(expect.objectContaining({ userId: params.userId, dseq: params.dseq }));
    });

    it("returns 409 when the row behind the insert conflict is already gone", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(undefined);
      deploymentSettingRepository.create.mockRejectedValue(createUniqueViolation());

      await expect(service.upsert(params, { runtimeLimitHours: 12 })).rejects.toMatchObject({ status: 409 });
    });

    it("leaves the runtime limit untouched for an update that does not mention it", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));
      deploymentSettingRepository.updateBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }) as never);

      await service.upsert(params, {});

      expect(deploymentSettingRepository.applyRuntimeLimit).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.updateBy).toHaveBeenCalledWith(params, {}, { returning: true });
    });
  });

  describe("upsert recording a close reason", () => {
    it("writes the close reason and its details onto the setting", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const change = { closeReason: "cost_or_budget", closeReasonDetails: "Cheaper elsewhere" } as const;

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.updateBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, closed: true, ...change }) as never);

      await service.upsert(params, change);

      expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(expect.anything(), "update");
      expect(deploymentSettingRepository.updateBy).toHaveBeenCalledWith(params, change, { returning: true });
    });

    it("returns 404 and creates no setting when the deployment has none", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.updateBy.mockResolvedValue(undefined as never);

      await expect(service.upsert(params, { closeReasonDetails: "Done testing" })).rejects.toMatchObject({
        status: 404,
        message: "Deployment setting not found"
      });
      expect(deploymentSettingRepository.create).not.toHaveBeenCalled();
    });

    it("rejects a close reason sent together with a runtime limit change", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      await expect(service.upsert(params, { runtimeLimitHours: 12, closeReason: "no_longer_needed" })).rejects.toMatchObject({
        status: 400,
        message: "Change the runtime limit and record a close reason in separate requests"
      });
      expect(deploymentSettingRepository.findOneBy).not.toHaveBeenCalled();
    });

    it("rejects close reason details sent together with a runtime limit removal", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      await expect(service.upsert(params, { runtimeLimitHours: null, closeReasonDetails: "Done testing" })).rejects.toMatchObject({ status: 400 });
      expect(deploymentSettingRepository.findOneBy).not.toHaveBeenCalled();
    });
  });

  describe("upsert removing a runtime limit", () => {
    it("clears the limit and its deadline", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12, runtimeEndsAt: faker.date.future() })
      );
      deploymentSettingRepository.updateBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: null }) as never);

      const result = await service.upsert(params, { runtimeLimitHours: null });

      expect(deploymentSettingRepository.updateBy).toHaveBeenCalledWith(params, { runtimeLimitHours: null, runtimeEndsAt: null }, { returning: true });
      expect(result).toEqual(expect.objectContaining({ runtimeLimitHours: null, runtimeEndsAt: null }));
    });

    it("creates an unlimited setting when the deployment has none", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(undefined);
      deploymentSettingRepository.updateBy.mockResolvedValue(undefined as never);
      deploymentSettingRepository.create.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: null }));

      const result = await service.upsert(params, { runtimeLimitHours: null });

      expect(deploymentSettingRepository.create).toHaveBeenCalledWith(expect.objectContaining({ ...params, runtimeLimitHours: null, runtimeEndsAt: null }));
      expect(result).toEqual(expect.objectContaining({ runtimeLimitHours: null }));
    });

    it("rejects a removal on a closed deployment", async () => {
      const { service, deploymentSettingRepository } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12, closed: true }));

      await expect(service.upsert(params, { runtimeLimitHours: null })).rejects.toMatchObject({ status: 400 });
      expect(deploymentSettingRepository.updateBy).not.toHaveBeenCalled();
    });

    it("publishes a funding command when the removed limit was anchored", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, domainEvents } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const wallet = createUserWallet({ userId: params.userId });

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12, runtimeEndsAt: faker.date.future() })
      );
      deploymentSettingRepository.updateBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: null }) as never);
      userWalletRepository.findById.mockResolvedValue(wallet);

      await service.upsert(params, { runtimeLimitHours: null });

      expect(domainEvents.publish).toHaveBeenCalledWith(
        expect.objectContaining({ data: { walletId: wallet.id, address: wallet.address, dseq: params.dseq } }),
        { singletonKey: `${FundDeploymentCommand.name}.${params.dseq}.${wallet.id}` }
      );
    });

    it("does not publish a funding command when the removed limit was never anchored", async () => {
      const { service, deploymentSettingRepository, domainEvents } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12, runtimeEndsAt: null }));
      deploymentSettingRepository.updateBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: null }) as never);

      await service.upsert(params, { runtimeLimitHours: null });

      expect(domainEvents.publish).not.toHaveBeenCalled();
    });
  });

  describe("syncing the close job with a runtime limit change", () => {
    it("moves the close job to the new deadline when an anchored limit is extended", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, deploymentCloseJobService } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const runtimeEndsAt = faker.date.future();
      const extended = createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24, runtimeEndsAt });

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(extended);
      userWalletRepository.findById.mockResolvedValue(createUserWallet({ userId: params.userId }));

      await service.upsert(params, { runtimeLimitHours: 24 });

      expect(deploymentCloseJobService.schedule).toHaveBeenCalledWith(
        { deploymentSettingId: extended.id, userId: extended.userId, dseq: extended.dseq },
        { startAfter: runtimeEndsAt, withCleanup: true }
      );
    });

    it("schedules no close job when the extended limit is not anchored yet", async () => {
      const { service, deploymentSettingRepository, deploymentCloseJobService } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24, runtimeEndsAt: null })
      );

      await service.upsert(params, { runtimeLimitHours: 24 });

      expect(deploymentCloseJobService.schedule).not.toHaveBeenCalled();
    });

    it("cancels the close job when an anchored limit is removed", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, deploymentCloseJobService } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const existing = createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12, runtimeEndsAt: faker.date.future() });

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(existing);
      deploymentSettingRepository.updateBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: null }) as never);
      userWalletRepository.findById.mockResolvedValue(createUserWallet({ userId: params.userId }));

      await service.upsert(params, { runtimeLimitHours: null });

      expect(deploymentCloseJobService.cancel).toHaveBeenCalledWith(existing.id);
    });

    it("cancels no close job when the removed limit was never anchored", async () => {
      const { service, deploymentSettingRepository, deploymentCloseJobService } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12, runtimeEndsAt: null }));
      deploymentSettingRepository.updateBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: null }) as never);

      await service.upsert(params, { runtimeLimitHours: null });

      expect(deploymentCloseJobService.cancel).not.toHaveBeenCalled();
    });

    it("still fulfils an extension when the close job cannot be rescheduled", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, deploymentCloseJobService } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24, runtimeEndsAt: faker.date.future() })
      );
      userWalletRepository.findById.mockResolvedValue(createUserWallet({ userId: params.userId }));
      deploymentCloseJobService.schedule.mockRejectedValue(new Error("queue unavailable"));

      const result = await service.upsert(params, { runtimeLimitHours: 24 });

      expect(result).toEqual(expect.objectContaining({ runtimeLimitHours: 24 }));
    });

    it("still fulfils a removal when the close job cannot be cancelled", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, deploymentCloseJobService } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12, runtimeEndsAt: faker.date.future() })
      );
      deploymentSettingRepository.updateBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: null }) as never);
      userWalletRepository.findById.mockResolvedValue(createUserWallet({ userId: params.userId }));
      deploymentCloseJobService.cancel.mockRejectedValue(new Error("queue unavailable"));

      const result = await service.upsert(params, { runtimeLimitHours: null });

      expect(result).toEqual(expect.objectContaining({ runtimeLimitHours: null }));
    });
  });

  describe("funding an extended runtime limit", () => {
    it("publishes a funding command when the extended deployment is already anchored", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, domainEvents } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const wallet = createUserWallet({ userId: params.userId });

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24, runtimeEndsAt: faker.date.future() })
      );
      userWalletRepository.findById.mockResolvedValue(wallet);

      await service.upsert(params, { runtimeLimitHours: 24 });

      expect(domainEvents.publish).toHaveBeenCalledWith(
        expect.objectContaining({ data: { walletId: wallet.id, address: wallet.address, dseq: params.dseq } }),
        { singletonKey: `${FundDeploymentCommand.name}.${params.dseq}.${wallet.id}` }
      );
    });

    it("funds an extended deployment from the wallet that owns its row, not the caller's", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, domainEvents } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const ownerWallet = createOrganizationWallet();
      const extended = createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24, runtimeEndsAt: faker.date.future() });

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(extended);
      deploymentSettingRepository.findOwnerWalletId.mockResolvedValue(ownerWallet.id);
      userWalletRepository.findById.mockResolvedValue(ownerWallet);

      await service.upsert(params, { runtimeLimitHours: 24 });

      expect(deploymentSettingRepository.findOwnerWalletId).toHaveBeenCalledWith(extended.id);
      expect(userWalletRepository.findById).toHaveBeenCalledWith(ownerWallet.id);
      expect(domainEvents.publish).toHaveBeenCalledWith(
        expect.objectContaining({ data: { walletId: ownerWallet.id, address: ownerWallet.address, dseq: params.dseq } }),
        { singletonKey: `${FundDeploymentCommand.name}.${params.dseq}.${ownerWallet.id}` }
      );
    });

    it("does not publish a funding command for an unanchored deployment", async () => {
      const { service, deploymentSettingRepository, domainEvents } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24, runtimeEndsAt: null })
      );

      await service.upsert(params, { runtimeLimitHours: 24 });

      expect(domainEvents.publish).not.toHaveBeenCalled();
    });

    it("does not publish a funding command when creating a limited setting", async () => {
      const { service, deploymentSettingRepository, domainEvents } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(undefined);
      deploymentSettingRepository.create.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));

      await service.upsert(params, { runtimeLimitHours: 12 });

      expect(domainEvents.publish).not.toHaveBeenCalled();
    });

    it("does not publish a funding command for an update that does not touch the limit", async () => {
      const { service, deploymentSettingRepository, domainEvents } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12, runtimeEndsAt: faker.date.future() })
      );
      deploymentSettingRepository.updateBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }) as never);

      await service.upsert(params, {});

      expect(domainEvents.publish).not.toHaveBeenCalled();
    });

    it("skips the funding command when the user has no wallet", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, domainEvents } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24, runtimeEndsAt: faker.date.future() })
      );
      userWalletRepository.findById.mockResolvedValue(undefined);

      const result = await service.upsert(params, { runtimeLimitHours: 24 });

      expect(domainEvents.publish).not.toHaveBeenCalled();
      expect(result).toEqual(expect.objectContaining({ runtimeLimitHours: 24 }));
    });

    it("returns the raised limit when the wallet lookup behind the funding command fails", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, domainEvents } = setup();
      const params = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.findOneBy.mockResolvedValue(createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 12 }));
      deploymentSettingRepository.applyRuntimeLimit.mockResolvedValue(
        createDeploymentSettingsOutput({ ...params, runtimeLimitHours: 24, runtimeEndsAt: faker.date.future() })
      );
      userWalletRepository.findById.mockRejectedValue(new Error("connection terminated"));

      const result = await service.upsert(params, { runtimeLimitHours: 24 });

      expect(result).toEqual(expect.objectContaining({ runtimeLimitHours: 24 }));
      expect(domainEvents.publish).not.toHaveBeenCalled();
    });
  });

  describe("create", () => {
    it("schedules the immediate reload of a team's deployment by the team's wallet, whoever filed it", async () => {
      const { service, deploymentSettingRepository, userWalletRepository, walletReloadJobService } = setup();
      const input = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };
      const teamWallet = createOrganizationWallet({ id: 42 });
      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.create.mockResolvedValue(createDeploymentSettingsOutput({ ...input, autoTopUpEnabled: true }));
      deploymentSettingRepository.findOwnerWalletId.mockResolvedValue(teamWallet.id);
      userWalletRepository.findById.mockResolvedValue(teamWallet);

      await service.create(input);

      expect(walletReloadJobService.scheduleImmediate).toHaveBeenCalledWith({ walletId: 42 });
    });

    it("creates through the reconciling path and schedules an immediate wallet reload", async () => {
      const { service, deploymentSettingRepository, walletReloadJobService } = setup();
      const input = { userId: faker.string.uuid(), dseq: faker.string.numeric(6) };

      deploymentSettingRepository.accessibleBy.mockReturnValue(deploymentSettingRepository);
      deploymentSettingRepository.create.mockResolvedValue(createDeploymentSettingsOutput({ ...input, autoTopUpEnabled: true }));

      const result = await service.create(input);

      expect(deploymentSettingRepository.create).toHaveBeenCalledWith(input);
      expect(walletReloadJobService.scheduleImmediate).toHaveBeenCalledWith({ userId: input.userId });
      expect(result).toEqual(expect.objectContaining({ autoTopUpEnabled: true }));
    });
  });

  /** Mirrors how drizzle surfaces a unique violation: a wrapper error carrying the driver error as its cause. */
  function createUniqueViolation() {
    const driverError = Object.assign(Object.create(PostgresError.prototype), {
      name: "PostgresError",
      code: "23505",
      constraint_name: "dseq_user_id_idx",
      message: 'duplicate key value violates unique constraint "dseq_user_id_idx"'
    });

    return new Error("Failed query: insert into deployment_settings", { cause: driverError });
  }

  function createDeploymentSettingsOutput(
    overrides: Partial<Omit<DeploymentSettingsOutput, "userId">> & { userId?: string } = {}
  ): DeploymentSettingsOutput & { userId: string } {
    return {
      id: faker.string.uuid(),
      userId: faker.string.uuid(),
      organizationId: faker.string.uuid(),
      projectId: null,
      dseq: faker.string.numeric(6),
      autoTopUpEnabled: false,
      closed: false,
      failoverEnabled: false,
      lastFundedAt: null,
      runtimeLimitHours: null,
      sdl: null,
      name: null,
      sealedSecrets: null,
      manifestVersion: null,
      templateId: null,
      templateVersionId: null,
      runtimeEndsAt: null,
      runtimeEndingNotifiedFor: null,
      providerUnreachableNotifiedFor: null,
      detectedGpus: null,
      offeredGpus: null,
      closeReason: null,
      closeReasonDetails: null,
      consoleCloseReason: null,
      createdAt: faker.date.past().toISOString(),
      updatedAt: faker.date.past().toISOString(),
      ...overrides
    };
  }

  function setup() {
    const deploymentSettingRepository = mock<DeploymentSettingRepository>();
    deploymentSettingRepository.findFiledKey.mockImplementation(async key => ({ key, isFiled: false }));
    deploymentSettingRepository.findOwnerWalletId.mockResolvedValue(7);
    const authService = mock<AuthService>();
    const drainingDeploymentService = mock<DrainingDeploymentService>();
    const walletReloadJobService = mock<WalletReloadJobService>();
    const deploymentCloseJobService = mock<DeploymentCloseJobService>();
    const userWalletRepository = mock<UserWalletRepository>();
    const domainEvents = mock<DomainEventsService>();

    const config = mockConfigService<DeploymentConfigService>({
      AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H: 24
    });

    const service = new DeploymentSettingService(
      deploymentSettingRepository,
      authService,
      drainingDeploymentService,
      walletReloadJobService,
      deploymentCloseJobService,
      config,
      userWalletRepository,
      domainEvents
    );

    return {
      service,
      deploymentSettingRepository,
      authService,
      drainingDeploymentService,
      walletReloadJobService,
      deploymentCloseJobService,
      config,
      userWalletRepository,
      domainEvents
    };
  }
});
