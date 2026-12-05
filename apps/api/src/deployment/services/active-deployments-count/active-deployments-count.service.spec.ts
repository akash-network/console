import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
import { ActiveDeploymentsCountService } from "./active-deployments-count.service";

import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(ActiveDeploymentsCountService.name, () => {
  it("returns active deployments count when user has wallet", async () => {
    const user = createUser();
    const activeCount = faker.number.int({ min: 0, max: 10 });

    const userWallet = createUserWallet();
    const { service, userWalletRepository, deploymentRepository } = setup({
      findOneByUserId: vi.fn().mockResolvedValue(userWallet),
      countActiveByOwner: vi.fn().mockResolvedValue(activeCount)
    });

    const result = await service.resolve(user);

    expect(userWalletRepository.findOneByUserId).toHaveBeenCalledWith(user.id);
    expect(deploymentRepository.countActiveByOwner).toHaveBeenCalledWith(userWallet.address);
    expect(result).toBe(activeCount);
  });

  it("throws error when user has no wallet", async () => {
    const user = createUser();

    const { service, userWalletRepository, logger } = setup({
      findOneByUserId: vi.fn().mockResolvedValue(null)
    });

    await expect(service.resolve(user)).rejects.toThrow("User wallet not found");

    expect(userWalletRepository.findOneByUserId).toHaveBeenCalledWith(user.id);
    expect(logger.warn).toHaveBeenCalledWith({
      userId: user.id,
      event: "NO_WALLET_ADDRESS"
    });
  });

  it("throws error when user wallet has no address", async () => {
    const user = createUser();

    const userWallet = createUserWallet({ address: null });
    const { service, userWalletRepository, logger } = setup({
      findOneByUserId: vi.fn().mockResolvedValue(userWallet)
    });

    await expect(service.resolve(user)).rejects.toThrow("User wallet not found");

    expect(userWalletRepository.findOneByUserId).toHaveBeenCalledWith(user.id);
    expect(logger.warn).toHaveBeenCalledWith({
      userId: user.id,
      event: "NO_WALLET_ADDRESS"
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: ActiveDeploymentsCountService.name });
  });

  function setup(input?: { findOneByUserId?: UserWalletRepository["findOneByUserId"]; countActiveByOwner?: DeploymentRepository["countActiveByOwner"] }) {
    const mocks = {
      userWalletRepository: mock<UserWalletRepository>({
        findOneByUserId: input?.findOneByUserId ?? vi.fn()
      }),
      deploymentRepository: mock<DeploymentRepository>({
        countActiveByOwner: input?.countActiveByOwner ?? vi.fn()
      }),
      logger: mock<ReturnType<CreateLogger>>()
    };

    const createLogger = vi.fn<CreateLogger>(() => mocks.logger);

    const service = new ActiveDeploymentsCountService(mocks.deploymentRepository, mocks.userWalletRepository, createLogger);

    return { service, createLogger, ...mocks };
  }
});
