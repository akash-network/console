import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import type { DeploymentSettingService } from "@src/deployment/services/deployment-setting/deployment-setting.service";
import { DeploymentSettingController } from "./deployment-setting.controller";

import { createUser } from "@test/seeders/user.seeder";

describe(DeploymentSettingController.name, () => {
  describe("findV2", () => {
    it("uses provided userId", async () => {
      const { controller, deploymentSettingService, setting } = setup();
      const userId = faker.string.uuid();
      const dseq = faker.string.numeric(6);
      deploymentSettingService.findByUserIdAndDseq.mockResolvedValue(setting);

      const result = await controller.findV2({ dseq, userId });

      expect(result).toEqual({ data: setting });
      expect(deploymentSettingService.findByUserIdAndDseq).toHaveBeenCalledWith({ userId, dseq });
    });

    it("defaults userId to current user when not provided", async () => {
      const { controller, deploymentSettingService, setting, user } = setup();
      const dseq = faker.string.numeric(6);
      deploymentSettingService.findByUserIdAndDseq.mockResolvedValue(setting);

      const result = await controller.findV2({ dseq });

      expect(result).toEqual({ data: setting });
      expect(deploymentSettingService.findByUserIdAndDseq).toHaveBeenCalledWith({ userId: user.id, dseq });
    });

    it("throws 404 when setting not found", async () => {
      const { controller, deploymentSettingService } = setup();
      deploymentSettingService.findByUserIdAndDseq.mockResolvedValue(undefined);

      await expect(() => controller.findV2({ dseq: faker.string.numeric(6) })).rejects.toThrow("Deployment setting not found");
    });
  });

  describe("createV2", () => {
    it("uses provided userId", async () => {
      const { controller, deploymentSettingService, setting } = setup();
      const userId = faker.string.uuid();
      const dseq = faker.string.numeric(6);
      deploymentSettingService.create.mockResolvedValue(setting);

      const result = await controller.createV2({ dseq, userId });

      expect(result).toEqual({ data: setting });
      expect(deploymentSettingService.create).toHaveBeenCalledWith({ dseq, userId });
    });

    it("defaults userId to current user when not provided", async () => {
      const { controller, deploymentSettingService, setting, user } = setup();
      const dseq = faker.string.numeric(6);
      deploymentSettingService.create.mockResolvedValue(setting);

      const result = await controller.createV2({ dseq });

      expect(result).toEqual({ data: setting });
      expect(deploymentSettingService.create).toHaveBeenCalledWith({ dseq, userId: user.id });
    });
  });

  describe("upsertV2", () => {
    it("uses provided userId", async () => {
      const { controller, deploymentSettingService, setting } = setup();
      const userId = faker.string.uuid();
      const dseq = faker.string.numeric(6);
      deploymentSettingService.upsert.mockResolvedValue(setting);

      const result = await controller.upsertV2({ dseq, userId, runtimeLimitHours: 12 });

      expect(result).toEqual({ data: setting });
      expect(deploymentSettingService.upsert).toHaveBeenCalledWith({ userId, dseq }, { runtimeLimitHours: 12 });
    });

    it("defaults userId to current user when not provided", async () => {
      const { controller, deploymentSettingService, setting, user } = setup();
      const dseq = faker.string.numeric(6);
      deploymentSettingService.upsert.mockResolvedValue(setting);

      const result = await controller.upsertV2({ dseq, runtimeLimitHours: 12 });

      expect(result).toEqual({ data: setting });
      expect(deploymentSettingService.upsert).toHaveBeenCalledWith({ userId: user.id, dseq }, { runtimeLimitHours: 12 });
    });

    it("throws 404 when setting not found", async () => {
      const { controller, deploymentSettingService } = setup();
      deploymentSettingService.upsert.mockResolvedValue(undefined as never);

      await expect(() => controller.upsertV2({ dseq: faker.string.numeric(6), runtimeLimitHours: 12 })).rejects.toThrow("Deployment setting not found");
    });
  });

  function setup() {
    const user = createUser();
    const deploymentSettingService = mock<DeploymentSettingService>();
    const authService = mock<AuthService>({
      currentUser: user
    });
    const controller = new DeploymentSettingController(deploymentSettingService, authService);
    container.register(AuthService, { useValue: authService });

    const setting = {
      id: faker.string.uuid(),
      userId: user.id,
      organizationId: null,
      projectId: null,
      dseq: faker.string.numeric(6),
      autoTopUpEnabled: faker.datatype.boolean(),
      closed: false,
      sdl: "sdl",
      estimatedTopUpAmount: faker.number.float({ min: 0, max: 100 }),
      topUpFrequencyMs: faker.number.int({ min: 1000, max: 100000 }),
      runtimeLimitHours: null,
      runtimeEndsAt: null,
      consoleCloseReason: null,
      createdAt: faker.date.recent().toISOString(),
      updatedAt: faker.date.recent().toISOString()
    };

    return { controller, deploymentSettingService, authService, user, setting };
  }
});
