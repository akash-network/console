import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { BalancesService } from "@src/billing/services/balances/balances.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { RemainingCreditsService } from "./remaining-credits.service";

import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(RemainingCreditsService.name, () => {
  it("returns remaining credits when user has wallet", async () => {
    const user = createUser();
    const remainingCreditsInUusdc = 100_000_000;
    const expectedCreditsInUsdc = 100;

    const userWallet = createUserWallet();
    const { service, userWalletRepository, balanceService } = setup({
      findOneByUserId: vi.fn().mockResolvedValue(userWallet),
      retrieveDeploymentLimit: vi.fn().mockResolvedValue(remainingCreditsInUusdc)
    });

    const result = await service.resolve(user);

    expect(userWalletRepository.findOneByUserId).toHaveBeenCalledWith(user.id);
    expect(balanceService.retrieveDeploymentLimit).toHaveBeenCalledWith(userWallet);
    expect(result).toBe(expectedCreditsInUsdc);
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

    expect(createLogger).toHaveBeenCalledWith({ context: RemainingCreditsService.name });
  });

  function setup(input?: { findOneByUserId?: UserWalletRepository["findOneByUserId"]; retrieveDeploymentLimit?: BalancesService["retrieveDeploymentLimit"] }) {
    const mocks = {
      userWalletRepository: mock<UserWalletRepository>({
        findOneByUserId: input?.findOneByUserId ?? vi.fn()
      }),
      balanceService: mock<BalancesService>({
        retrieveDeploymentLimit: input?.retrieveDeploymentLimit ?? vi.fn()
      }),
      logger: mock<ReturnType<CreateLogger>>()
    };

    const createLogger = vi.fn<CreateLogger>(() => mocks.logger);

    const service = new RemainingCreditsService(mocks.balanceService, mocks.userWalletRepository, createLogger);

    return { service, createLogger, ...mocks };
  }
});
