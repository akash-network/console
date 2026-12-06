import type { Deployment, DeploymentGroup, Lease, Provider } from "@akashnetwork/database/dbSchemas/akash";
import type { Block, Day } from "@akashnetwork/database/dbSchemas/base";
import type { CreationAttributes } from "sequelize";
import { Op } from "sequelize";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import type { UserWalletSeedMoveRepository } from "@src/billing/repositories/user-wallet-seed-move/user-wallet-seed-move.repository";
import type { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import { CHAIN_DB } from "@src/chain";
import { UsageRepository, WALLET_MIGRATION_DATE } from "./usage.repository";

import { createAkashAddress, createAkashBlock, createDay, createDeployment, createDeploymentGroup, createLease, createProvider } from "@test/seeders";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(UsageRepository.name, () => {
  describe("getHistory", () => {
    const testAddress = createAkashAddress();
    let createdDayIds: string[] = [];
    let createdLeaseIds: string[] = [];
    let createdBlockHeights: number[] = [];
    let createdDeploymentIds: string[] = [];
    let createdDeploymentGroupIds: string[] = [];
    let createdProviderAddresses: string[] = [];

    afterEach(async () => {
      const chainDb = container.resolve(CHAIN_DB);
      await chainDb.models.lease.destroy({
        where: {
          id: { [Op.in]: createdLeaseIds }
        }
      });

      await chainDb.models.deploymentGroup.destroy({
        where: {
          id: { [Op.in]: createdDeploymentGroupIds }
        }
      });

      await chainDb.models.deployment.destroy({
        where: {
          id: { [Op.in]: createdDeploymentIds }
        }
      });

      await chainDb.models.provider.destroy({
        where: {
          owner: { [Op.in]: createdProviderAddresses }
        }
      });

      await chainDb.models.block.destroy({
        where: {
          height: { [Op.in]: createdBlockHeights }
        }
      });

      await chainDb.models.day.destroy({
        where: {
          id: { [Op.in]: createdDayIds }
        }
      });

      createdDayIds = [];
      createdLeaseIds = [];
      createdBlockHeights = [];
      createdDeploymentIds = [];
      createdDeploymentGroupIds = [];
      createdProviderAddresses = [];
    });

    it("returns usage history for date range with no leases", async () => {
      const { usageRepository } = setup();
      const startDate = "2023-01-01";
      const endDate = "2023-01-03";

      const results = await usageRepository.getHistory([testAddress], startDate, endDate);

      expect(results).toHaveLength(3);
      expect(results[0]).toMatchObject({
        date: startDate,
        activeDeployments: 0,
        dailyAktSpent: 0,
        totalAktSpent: 0,
        dailyUsdcSpent: 0,
        totalUsdcSpent: 0,
        dailyActSpent: 0,
        totalActSpent: 0,
        dailyUsdSpent: 0,
        totalUsdSpent: 0
      });
    });

    it("calculates usage for active leases with AKT denomination", async () => {
      const { usageRepository } = setup();
      const startDate = "2023-01-01";
      const endDate = "2023-01-02";

      await createTestDay({
        date: new Date("2023-01-01"),
        firstBlockHeight: 100,
        lastBlockHeight: 200,
        lastBlockHeightYet: 200,
        aktPrice: 2.5
      });

      await createTestDay({
        date: new Date("2023-01-02"),
        firstBlockHeight: 200,
        lastBlockHeight: 300,
        lastBlockHeightYet: 300,
        aktPrice: 2.75
      });

      await createTestBlock({ height: 50 });
      await createTestBlock({ height: 150 });
      await createTestBlock({ height: 250 });
      await createTestBlock({ height: 350 });

      await createTestLease({
        owner: testAddress,
        createdHeight: 50,
        closedHeight: 350,
        price: 1_000_000,
        denom: "uakt"
      });

      const results = await usageRepository.getHistory([testAddress], startDate, endDate);

      expect(results).toHaveLength(2);

      expect(results[0]).toMatchObject({
        date: "2023-01-01",
        activeDeployments: 1,
        dailyAktSpent: 100,
        totalAktSpent: 100,
        dailyUsdSpent: 250,
        totalUsdSpent: 250
      });

      expect(results[1]).toMatchObject({
        date: "2023-01-02",
        activeDeployments: 1,
        dailyAktSpent: 100,
        totalAktSpent: 200,
        dailyUsdSpent: 275,
        totalUsdSpent: 525
      });
    });

    it("calculates usage for active leases with USDC denomination", async () => {
      const { usageRepository } = setup();
      const startDate = "2023-01-01";
      const endDate = "2023-01-01";

      await createTestDay({
        date: new Date("2023-01-01"),
        firstBlockHeight: 100,
        lastBlockHeight: 200,
        lastBlockHeightYet: 200,
        aktPrice: 2.5
      });

      await createTestBlock({ height: 150 });

      await createTestLease({
        owner: testAddress,
        createdHeight: 50,
        closedHeight: 250,
        price: 500_000,
        denom: "uusdc"
      });

      const results = await usageRepository.getHistory([testAddress], startDate, endDate);

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        date: "2023-01-01",
        activeDeployments: 1,
        dailyAktSpent: 0,
        dailyUsdcSpent: 50,
        totalUsdcSpent: 50,
        dailyActSpent: 50,
        totalActSpent: 50,
        dailyUsdSpent: 50,
        totalUsdSpent: 50
      });
    });

    it("handles multiple leases with different denominations", async () => {
      const { usageRepository } = setup();
      const startDate = "2023-01-01";
      const endDate = "2023-01-01";

      await createTestDay({
        date: new Date("2023-01-01"),
        firstBlockHeight: 100,
        lastBlockHeight: 200,
        lastBlockHeightYet: 200,
        aktPrice: 3.0
      });

      await createTestBlock({ height: 150 });

      await createTestLease({
        owner: testAddress,
        createdHeight: 50,
        closedHeight: 250,
        price: 2_000_000,
        denom: "uakt"
      });

      await createTestLease({
        owner: testAddress,
        createdHeight: 75,
        closedHeight: 275,
        price: 1_500_000,
        denom: "uusdc"
      });

      const results = await usageRepository.getHistory([testAddress], startDate, endDate);

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        date: "2023-01-01",
        activeDeployments: 2,
        dailyAktSpent: 200,
        dailyUsdcSpent: 150,
        dailyActSpent: 150,
        dailyUsdSpent: 750
      });
    });

    it("excludes leases from other addresses", async () => {
      const { usageRepository } = setup();
      const otherAddress = createAkashAddress();
      const startDate = "2023-01-01";
      const endDate = "2023-01-01";

      await createTestDay({
        date: new Date("2023-01-01"),
        firstBlockHeight: 100,
        lastBlockHeight: 200,
        lastBlockHeightYet: 200,
        aktPrice: 2.5
      });

      await createTestBlock({ height: 150 });

      await createTestLease({
        owner: testAddress,
        createdHeight: 50,
        closedHeight: 250,
        price: 1000000,
        denom: "uakt"
      });

      await createTestLease({
        owner: otherAddress,
        createdHeight: 50,
        closedHeight: 250,
        price: 5000000,
        denom: "uakt"
      });

      const results = await usageRepository.getHistory([testAddress], startDate, endDate);

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        activeDeployments: 1,
        dailyAktSpent: 100
      });
    });

    it("includes leases from every address asked for", async () => {
      const addressLeft = createAkashAddress();
      const { usageRepository } = setup();
      await createTestDay({ date: new Date("2023-01-01"), firstBlockHeight: 100, lastBlockHeight: 200, lastBlockHeightYet: 200, aktPrice: 2.5 });
      await createTestBlock({ height: 150 });
      await createTestLease({ owner: testAddress, createdHeight: 50, closedHeight: 250, price: 1000000, denom: "uakt" });
      await createTestLease({ owner: addressLeft, createdHeight: 50, closedHeight: 250, price: 2000000, denom: "uakt" });

      const results = await usageRepository.getHistory([testAddress, addressLeft], "2023-01-01", "2023-01-01");

      expect(results).toEqual([expect.objectContaining({ activeDeployments: 2, dailyAktSpent: 300 })]);
    });

    async function createTestDay(overrides: Partial<CreationAttributes<Day>> = {}) {
      const day = await createDay(overrides);
      createdDayIds.push(day.id);
      return day;
    }

    async function createTestBlock(overrides: Partial<CreationAttributes<Block>> = {}) {
      const block = await createAkashBlock(overrides);
      createdBlockHeights.push(block.height);
      return block;
    }

    async function createTestProvider(overrides: Partial<CreationAttributes<Provider>> = {}) {
      const provider = await createProvider(overrides);
      createdProviderAddresses.push(provider.owner);
      return provider;
    }

    async function createTestDeployment(overrides: Partial<CreationAttributes<Deployment>> = {}) {
      const deployment = await createDeployment(overrides);
      createdDeploymentIds.push(deployment.id);
      return deployment;
    }

    async function createTestDeploymentGroup(overrides: Partial<CreationAttributes<DeploymentGroup>> = {}) {
      const deploymentGroup = await createDeploymentGroup(overrides);
      createdDeploymentGroupIds.push(deploymentGroup.id);
      return deploymentGroup;
    }

    async function createTestLease(overrides: Partial<CreationAttributes<Lease>> = {}) {
      const providerAddress = overrides.providerAddress || (await createTestProvider()).owner;
      const deployment = await createTestDeployment({ owner: overrides.owner || testAddress });
      const deploymentGroup = await createTestDeploymentGroup({
        deploymentId: deployment.id,
        owner: overrides.owner || testAddress
      });

      const lease = await createLease({
        deploymentId: deployment.id,
        deploymentGroupId: deploymentGroup.id,
        providerAddress,
        ...overrides
      });
      createdLeaseIds.push(lease.id);
      return lease;
    }
  });

  describe("resolveAddresses", () => {
    it("answers with the address alone when no wallet has it", async () => {
      const { usageRepository, userWalletSeedMoveRepository } = setup();
      const address = createAkashAddress();

      await expect(usageRepository.resolveAddresses(address, { includesAddressesLeft: true })).resolves.toEqual([address]);
      expect(userWalletSeedMoveRepository.findAddressesLeftBy).not.toHaveBeenCalled();
    });

    it("lists the address the wallet has, then the ones it left, then the one from before the migration", async () => {
      const { usageRepository, userWalletRepository, userWalletSeedMoveRepository, txManagerService } = setup();
      const wallet = createUserWallet({ createdAt: new Date("2024-11-01") });
      const [addressLeft, addressBeforeMigration] = [createAkashAddress(), createAkashAddress()];
      userWalletRepository.findOneByAddress.mockResolvedValue(wallet);
      userWalletSeedMoveRepository.findAddressesLeftBy.mockResolvedValue([addressLeft]);
      txManagerService.getDerivedWalletAddress.mockResolvedValue(addressBeforeMigration);

      await expect(usageRepository.resolveAddresses(wallet.address!, { includesAddressesLeft: true })).resolves.toEqual([
        wallet.address,
        addressLeft,
        addressBeforeMigration
      ]);
      expect(userWalletSeedMoveRepository.findAddressesLeftBy).toHaveBeenCalledWith({ id: wallet.id, address: wallet.address });
      expect(txManagerService.getDerivedWalletAddress).toHaveBeenCalledWith(wallet.id, { walletVersion: "v1" });
    });

    it("leaves out the addresses the wallet left for a caller not allowed to know them", async () => {
      const { usageRepository, userWalletRepository, userWalletSeedMoveRepository, txManagerService } = setup();
      const wallet = createUserWallet({ createdAt: new Date("2024-11-01") });
      const addressBeforeMigration = createAkashAddress();
      userWalletRepository.findOneByAddress.mockResolvedValue(wallet);
      userWalletSeedMoveRepository.findAddressesLeftBy.mockResolvedValue([createAkashAddress()]);
      txManagerService.getDerivedWalletAddress.mockResolvedValue(addressBeforeMigration);

      const addresses = await usageRepository.resolveAddresses(wallet.address!, { includesAddressesLeft: false });

      expect(addresses).toEqual([wallet.address, addressBeforeMigration]);
      expect(userWalletSeedMoveRepository.findAddressesLeftBy).not.toHaveBeenCalled();
    });

    it("lists an address once when the wallet left the one from before the migration in a move", async () => {
      const { usageRepository, userWalletRepository, userWalletSeedMoveRepository, txManagerService } = setup();
      const wallet = createUserWallet({ createdAt: new Date("2024-11-01") });
      const addressBeforeMigration = createAkashAddress();
      userWalletRepository.findOneByAddress.mockResolvedValue(wallet);
      userWalletSeedMoveRepository.findAddressesLeftBy.mockResolvedValue([addressBeforeMigration]);
      txManagerService.getDerivedWalletAddress.mockResolvedValue(addressBeforeMigration);

      await expect(usageRepository.resolveAddresses(wallet.address!, { includesAddressesLeft: true })).resolves.toEqual([
        wallet.address,
        addressBeforeMigration
      ]);
    });

    it("lists one address when the earlier derivation gives the one the wallet has", async () => {
      const { usageRepository, userWalletRepository, txManagerService } = setup();
      const wallet = createUserWallet({ createdAt: new Date("2024-11-01") });
      userWalletRepository.findOneByAddress.mockResolvedValue(wallet);
      txManagerService.getDerivedWalletAddress.mockResolvedValue(wallet.address!);

      await expect(usageRepository.resolveAddresses(wallet.address!, { includesAddressesLeft: true })).resolves.toEqual([wallet.address]);
    });

    it("derives no earlier address for a wallet made since the migration", async () => {
      const { usageRepository, userWalletRepository, txManagerService } = setup();
      const wallet = createUserWallet({ createdAt: WALLET_MIGRATION_DATE });
      userWalletRepository.findOneByAddress.mockResolvedValue(wallet);

      await expect(usageRepository.resolveAddresses(wallet.address!, { includesAddressesLeft: true })).resolves.toEqual([wallet.address]);
      expect(txManagerService.getDerivedWalletAddress).not.toHaveBeenCalled();
    });

    it("keeps the addresses the wallet left when the one from before the migration cannot be derived", async () => {
      const { usageRepository, userWalletRepository, userWalletSeedMoveRepository, txManagerService } = setup();
      const wallet = createUserWallet({ createdAt: new Date("2024-11-01") });
      const addressLeft = createAkashAddress();
      userWalletRepository.findOneByAddress.mockResolvedValue(wallet);
      userWalletSeedMoveRepository.findAddressesLeftBy.mockResolvedValue([addressLeft]);
      txManagerService.getDerivedWalletAddress.mockRejectedValue(new Error("derivation failed"));

      await expect(usageRepository.resolveAddresses(wallet.address!, { includesAddressesLeft: true })).resolves.toEqual([wallet.address, addressLeft]);
    });
  });

  function setup() {
    const userWalletRepository = mock<UserWalletRepository>({ findOneByAddress: vi.fn().mockResolvedValue(undefined) });
    const userWalletSeedMoveRepository = mock<UserWalletSeedMoveRepository>({ findAddressesLeftBy: vi.fn().mockResolvedValue([]) });
    const txManagerService = mock<TxManagerService>({ getDerivedWalletAddress: vi.fn().mockResolvedValue("") });
    const usageRepository = new UsageRepository(container.resolve(CHAIN_DB), userWalletRepository, userWalletSeedMoveRepository, txManagerService);

    return { usageRepository, userWalletRepository, userWalletSeedMoveRepository, txManagerService };
  }
});
