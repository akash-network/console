import { faker } from "@faker-js/faker";
import { addDays, format } from "date-fns";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { AuthService } from "@src/auth/services/auth.service";
import type { DeploymentSpendRepository } from "@src/billing/repositories/deployment-spend/deployment-spend.repository";
import type { BillingUsageRawResult, UsageRepository } from "@src/billing/repositories/usage/usage.repository";
import type { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
import { GpuFormattingService } from "@src/gpu/services/gpu-formatting/gpu-formatting.service";
import { UsageService } from "./usage.service";

import { createAkashAddress } from "@test/seeders";
import { createBillingUsage } from "@test/seeders/billing-usage.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(UsageService.name, () => {
  describe("getHistory", () => {
    it("should return usage history data from repository", async () => {
      const { address, startDate, endDate, data, service, usageRepository } = setup();
      const result = await service.getHistory(address, startDate, endDate);

      expect(usageRepository.getHistory).toHaveBeenCalledWith([address], startDate, endDate);
      expect(result).toEqual(data);
    });

    it("should handle empty history data", async () => {
      const { address, startDate, endDate, service, usageRepository } = setup({
        usageData: []
      });
      usageRepository.getHistory.mockResolvedValue([]);

      const result = await service.getHistory(address, startDate, endDate);

      expect(usageRepository.getHistory).toHaveBeenCalledWith([address], startDate, endDate);
      expect(result).toEqual([]);
    });
  });

  describe("when the wallet has left addresses for another seed", () => {
    it("reads what it spent from them when a user of that wallet asks", async () => {
      const addressLeft = createAkashAddress();
      const { address, startDate, endDate, service, usageRepository, walletReaderService, caller } = setup({ caller: "uses_the_wallet" });
      usageRepository.resolveAddresses.mockResolvedValue([address, addressLeft]);

      await service.getHistory(address, startDate, endDate);

      expect(walletReaderService.findReadableWalletByUserId).toHaveBeenCalledWith(caller?.id);
      expect(usageRepository.resolveAddresses).toHaveBeenCalledWith(address, { includesAddressesLeft: true });
      expect(usageRepository.getHistory).toHaveBeenCalledWith([address, addressLeft], startDate, endDate);
    });

    it("reads the history, the deployments and the gpu usage of the same addresses for the stats", async () => {
      const addressLeft = createAkashAddress();
      const { address, startDate, endDate, service, usageRepository, deploymentRepository, deploymentSpendRepository } = setup({ caller: "uses_the_wallet" });
      usageRepository.resolveAddresses.mockResolvedValue([address, addressLeft]);

      await service.getHistoryStats(address, startDate, endDate);

      expect(usageRepository.resolveAddresses).toHaveBeenCalledTimes(1);
      expect(usageRepository.resolveAddresses).toHaveBeenCalledWith(address, { includesAddressesLeft: true });
      expect(usageRepository.getHistory).toHaveBeenCalledWith([address, addressLeft], startDate, endDate);
      expect(deploymentRepository.countActiveInWindow).toHaveBeenCalledWith([address, addressLeft], { startDate, endDate });
      expect(deploymentSpendRepository.findGpuUsage).toHaveBeenCalledWith({ owners: [address, addressLeft], startDate, endDate });
    });

    it.each(["uses_another_wallet", "has_no_wallet"] as const)("does not tell a caller who %s which addresses they are", async caller => {
      const { address, startDate, endDate, service, usageRepository } = setup({ caller });

      await service.getHistory(address, startDate, endDate);

      expect(usageRepository.resolveAddresses).toHaveBeenCalledWith(address, { includesAddressesLeft: false });
    });

    it("does not tell a caller who is not signed in which addresses they are", async () => {
      const { address, startDate, endDate, service, usageRepository, walletReaderService } = setup();

      await service.getHistoryStats(address, startDate, endDate);

      expect(usageRepository.resolveAddresses).toHaveBeenCalledWith(address, { includesAddressesLeft: false });
      expect(walletReaderService.findReadableWalletByUserId).not.toHaveBeenCalled();
    });
  });

  describe("getHistoryStats", () => {
    describe("when history data is available", () => {
      it("should calculate statistics from usage history", async () => {
        const { address, startDate, endDate, service, usageRepository, deploymentRepository, totalDeployments } = setup({
          totalDeployments: 25
        });
        const result = await service.getHistoryStats(address, startDate, endDate);

        expect(usageRepository.getHistory).toHaveBeenCalledWith([address], startDate, endDate);
        expect(deploymentRepository.countActiveInWindow).toHaveBeenCalledWith([address], { startDate, endDate });

        expect(result).toEqual({
          totalSpent: 15.55,
          averageSpentPerDay: 5.18,
          totalDeployments,
          averageDeploymentsPerDay: 8.33,
          gpuHours: 0,
          gpuModels: []
        });
      });

      it("should handle single day of data", async () => {
        const { data, address, startDate, endDate, service, usageRepository, totalDeployments } = setup({
          totalDeployments: 25
        });
        const singleDayData = [data[0]];
        usageRepository.getHistory.mockResolvedValue(singleDayData);

        const result = await service.getHistoryStats(address, startDate, endDate);

        expect(result).toEqual({
          totalSpent: 7.75,
          averageSpentPerDay: 7.75,
          totalDeployments,
          averageDeploymentsPerDay: 25.0,
          gpuHours: 0,
          gpuModels: []
        });
      });

      it("should handle zero total leases", async () => {
        const { address, startDate, endDate, service, deploymentRepository } = setup();
        deploymentRepository.countActiveInWindow.mockResolvedValue(0);

        const result = await service.getHistoryStats(address, startDate, endDate);

        expect(result).toEqual({
          totalSpent: 15.55,
          averageSpentPerDay: 5.18,
          totalDeployments: 0,
          averageDeploymentsPerDay: 0.0,
          gpuHours: 0,
          gpuModels: []
        });
      });
    });

    describe("when history data is empty", () => {
      it("should return zero values for all statistics", async () => {
        const { address, startDate, endDate, service, usageRepository, deploymentRepository } = setup({
          usageData: [],
          totalDeployments: 0
        });
        const result = await service.getHistoryStats(address, startDate, endDate);

        expect(usageRepository.getHistory).toHaveBeenCalledWith([address], startDate, endDate);
        expect(deploymentRepository.countActiveInWindow).toHaveBeenCalledWith([address], { startDate, endDate });

        expect(result).toEqual({
          totalSpent: 0,
          averageSpentPerDay: 0,
          totalDeployments: 0,
          averageDeploymentsPerDay: 0,
          gpuHours: 0,
          gpuModels: []
        });
      });
    });

    describe("when history data exists but no leases", () => {
      it("should return stats with zero spending but calculate averages correctly", async () => {
        const { address, startDate, endDate, service } = setup({
          totalDeployments: 0
        });
        const result = await service.getHistoryStats(address, startDate, endDate);

        expect(result).toEqual({
          totalSpent: 15.55,
          averageSpentPerDay: 5.18,
          totalDeployments: 0,
          averageDeploymentsPerDay: 0,
          gpuHours: 0,
          gpuModels: []
        });
      });
    });

    describe("when leases used gpus", () => {
      it("sums every deployment's gpu hours to hundredths and lists each model's display name once", async () => {
        const { address, startDate, endDate, service, deploymentSpendRepository } = setup();
        deploymentSpendRepository.findGpuUsage.mockResolvedValue([
          { dseq: "1", gpuHours: 2.004, gpuModels: ["h100"] },
          { dseq: "2", gpuHours: 4, gpuModels: ["H100", "a100"] }
        ]);

        const result = await service.getHistoryStats(address, startDate, endDate);

        expect(result).toMatchObject({ gpuHours: 6, gpuModels: ["A100", "H100"] });
      });

      it("reads the gpu usage of every address the wallet spent from over the range", async () => {
        const earlierAddress = createAkashAddress();
        const { address, startDate, endDate, service, usageRepository, deploymentSpendRepository } = setup();
        usageRepository.resolveAddresses.mockResolvedValue([address, earlierAddress]);

        await service.getHistoryStats(address, startDate, endDate);

        expect(usageRepository.resolveAddresses).toHaveBeenCalledWith(address, { includesAddressesLeft: false });
        expect(deploymentSpendRepository.findGpuUsage).toHaveBeenCalledWith({ owners: [address, earlierAddress], startDate, endDate });
      });

      it("counts the deployments of every address the wallet spent from over the range", async () => {
        const addressLeft = createAkashAddress();
        const { address, startDate, endDate, service, usageRepository, deploymentRepository } = setup();
        usageRepository.resolveAddresses.mockResolvedValue([address, addressLeft]);

        await service.getHistoryStats(address, startDate, endDate);

        expect(deploymentRepository.countActiveInWindow).toHaveBeenCalledWith([address, addressLeft], { startDate, endDate });
      });

      it("reports the gpu usage when the history has no day", async () => {
        const { address, startDate, endDate, service, deploymentSpendRepository } = setup({ usageData: [] });
        deploymentSpendRepository.findGpuUsage.mockResolvedValue([{ dseq: "1", gpuHours: 1.5, gpuModels: ["t4"] }]);

        const result = await service.getHistoryStats(address, startDate, endDate);

        expect(result).toMatchObject({ gpuHours: 1.5, gpuModels: ["T4"] });
      });
    });

    describe("edge cases and error handling", () => {
      it("should handle repository errors gracefully", async () => {
        const { address, startDate, endDate, service, usageRepository } = setup();

        usageRepository.getHistory.mockRejectedValue(new Error("Database error"));

        await expect(service.getHistoryStats(address, startDate, endDate)).rejects.toThrow("Database error");
      });

      it("should handle lease repository errors gracefully", async () => {
        const { address, startDate, endDate, service, usageRepository, deploymentRepository } = setup();

        const mockUsageData = [
          createBillingUsage({
            date: "2024-01-01",
            activeDeployments: 1,
            dailyAktSpent: 5.5,
            totalAktSpent: 5.5,
            dailyUsdcSpent: 2.25,
            totalUsdcSpent: 2.25,
            dailyUsdSpent: 7.75,
            totalUsdSpent: 7.75
          })
        ];

        usageRepository.getHistory.mockResolvedValue(mockUsageData);
        deploymentRepository.countActiveInWindow.mockRejectedValue(new Error("Lease DB error"));

        await expect(service.getHistoryStats(address, startDate, endDate)).rejects.toThrow("Lease DB error");
      });

      it("should handle large numbers and rounding correctly", async () => {
        const { address, startDate, endDate, service, usageRepository, deploymentRepository } = setup();

        const mockUsageData = [
          createBillingUsage({
            date: "2024-01-01",
            activeDeployments: 1,
            dailyAktSpent: 100.123456789,
            totalAktSpent: 100.123456789,
            dailyUsdcSpent: 50.987654321,
            totalUsdcSpent: 50.987654321,
            dailyUsdSpent: 151.11111111,
            totalUsdSpent: 151.11111111
          }),
          createBillingUsage({
            date: "2024-01-02",
            activeDeployments: 1,
            dailyAktSpent: 200.987654321,
            totalAktSpent: 301.11111111,
            dailyUsdcSpent: 75.123456789,
            totalUsdcSpent: 126.11111111,
            dailyUsdSpent: 276.11111111,
            totalUsdSpent: 427.222222221
          })
        ];

        usageRepository.getHistory.mockResolvedValue(mockUsageData);
        deploymentRepository.countActiveInWindow.mockResolvedValue(1000);

        const result = await service.getHistoryStats(address, startDate, endDate);

        expect(result.totalSpent).toBe(427.22);
        expect(result.averageSpentPerDay).toBe(213.61);
        expect(result.totalDeployments).toBe(1000);
        expect(result.averageDeploymentsPerDay).toBe(500.0);
      });
    });
  });

  function setup(input?: {
    usageData?: BillingUsageRawResult[];
    totalDeployments?: number;
    caller?: "uses_the_wallet" | "uses_another_wallet" | "has_no_wallet";
  }) {
    const address = createAkashAddress();
    const caller = input?.caller ? createUser() : undefined;
    const walletOfCaller = {
      uses_the_wallet: createUserWallet({ address }),
      uses_another_wallet: createUserWallet({ address: createAkashAddress() }),
      has_no_wallet: undefined
    }[input?.caller ?? "has_no_wallet"];
    const startDate = faker.date.past();
    const totalDeployments = input?.totalDeployments ?? faker.number.int({ min: 1, max: 20 });

    const mockUsageData = input?.usageData || [
      createBillingUsage({
        date: format(startDate, "yyyy-MM-dd"),
        activeDeployments: 1,
        dailyAktSpent: 5.5,
        totalAktSpent: 5.5,
        dailyUsdcSpent: 2.25,
        totalUsdcSpent: 2.25,
        dailyUsdSpent: 7.75,
        totalUsdSpent: 7.75
      }),
      createBillingUsage({
        date: format(addDays(startDate, 1), "yyyy-MM-dd"),
        activeDeployments: 2,
        dailyAktSpent: 3.2,
        totalAktSpent: 8.7,
        dailyUsdcSpent: 1.5,
        totalUsdcSpent: 3.75,
        dailyUsdSpent: 4.7,
        totalUsdSpent: 12.45
      }),
      createBillingUsage({
        date: format(addDays(startDate, 2), "yyyy-MM-dd"),
        activeDeployments: 1,
        dailyAktSpent: 2.1,
        totalAktSpent: 10.8,
        dailyUsdcSpent: 1.0,
        totalUsdcSpent: 4.75,
        dailyUsdSpent: 3.1,
        totalUsdSpent: 15.55
      })
    ];

    const usageRepository = mock<UsageRepository>({
      getHistory: vi.fn().mockResolvedValue(mockUsageData),
      resolveAddresses: vi.fn().mockResolvedValue([address])
    });

    const deploymentRepository = mock<DeploymentRepository>({
      countActiveInWindow: vi.fn().mockResolvedValue(totalDeployments)
    });

    const deploymentSpendRepository = mock<DeploymentSpendRepository>({
      findGpuUsage: vi.fn().mockResolvedValue([])
    });

    const walletReaderService = mock<WalletReaderService>({ findReadableWalletByUserId: vi.fn().mockResolvedValue(walletOfCaller) });
    const authService = new AuthService(mock<ExecutionContextService>({ get: vi.fn().mockReturnValue(caller) as ExecutionContextService["get"] }));

    const service = new UsageService(
      usageRepository,
      deploymentRepository,
      deploymentSpendRepository,
      new GpuFormattingService(),
      walletReaderService,
      authService
    );

    return {
      address,
      startDate: format(startDate, "yyyy-MM-dd"),
      endDate: format(addDays(startDate, 30), "yyyy-MM-dd"),
      data: mockUsageData,
      service,
      usageRepository,
      deploymentRepository,
      deploymentSpendRepository,
      walletReaderService,
      caller,
      totalDeployments
    };
  }
});
