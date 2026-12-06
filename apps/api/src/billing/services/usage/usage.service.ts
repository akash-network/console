import { singleton } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import { UsageHistoryResponse, UsageHistoryStats } from "@src/billing/http-schemas/usage.schema";
import { DeploymentSpendRepository } from "@src/billing/repositories/deployment-spend/deployment-spend.repository";
import { UsageRepository } from "@src/billing/repositories/usage/usage.repository";
import { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
import { GpuFormattingService } from "@src/gpu/services/gpu-formatting/gpu-formatting.service";

type GpuUsage = Pick<UsageHistoryStats, "gpuHours" | "gpuModels">;

@singleton()
export class UsageService {
  constructor(
    private readonly usageRepository: UsageRepository,
    private readonly deploymentRepository: DeploymentRepository,
    private readonly deploymentSpendRepository: DeploymentSpendRepository,
    private readonly gpuFormattingService: GpuFormattingService,
    private readonly walletReaderService: WalletReaderService,
    private readonly authService: AuthService
  ) {}

  async getHistory(address: string, startDate: string, endDate: string): Promise<UsageHistoryResponse> {
    return await this.usageRepository.getHistory(await this.#ownersOf(address), startDate, endDate);
  }

  async getHistoryStats(address: string, startDate: string, endDate: string): Promise<UsageHistoryStats> {
    const owners = await this.#ownersOf(address);
    const [historyData, totalDeployments, gpuUsage] = await Promise.all([
      this.usageRepository.getHistory(owners, startDate, endDate),
      this.deploymentRepository.countActiveInWindow(owners, { startDate, endDate }),
      this.#gpuUsageOf(owners, { startDate, endDate })
    ]);

    if (historyData.length === 0) {
      return {
        totalSpent: 0,
        averageSpentPerDay: 0,
        totalDeployments,
        averageDeploymentsPerDay: 0,
        ...gpuUsage
      };
    }

    const totalDailySpent = historyData.reduce((sum, day) => sum + day.dailyUsdSpent, 0);
    const averageSpentPerDay = totalDailySpent / historyData.length;

    const averageDeploymentsPerDay = totalDeployments / historyData.length;

    return {
      totalSpent: parseFloat(totalDailySpent.toFixed(2)),
      averageSpentPerDay: parseFloat(averageSpentPerDay.toFixed(2)),
      totalDeployments: totalDeployments,
      averageDeploymentsPerDay: parseFloat(averageDeploymentsPerDay.toFixed(2)),
      ...gpuUsage
    };
  }

  /** Usage is answered to anyone about any address, so only a caller asking about the wallet they use is shown what it spent from the addresses it left. */
  async #ownersOf(address: string): Promise<string[]> {
    return await this.usageRepository.resolveAddresses(address, { includesAddressesLeft: await this.#isWalletOfCaller(address) });
  }

  async #isWalletOfCaller(address: string): Promise<boolean> {
    const caller = this.authService.safeCurrentUser;
    const wallet = caller && (await this.walletReaderService.findReadableWalletByUserId(caller.id));

    return wallet?.address === address;
  }

  async #gpuUsageOf(owners: string[], range: { startDate: string; endDate: string }): Promise<GpuUsage> {
    const usage = await this.deploymentSpendRepository.findGpuUsage({ owners, ...range });
    const gpuHours = usage.reduce((sum, { gpuHours }) => sum + gpuHours, 0);

    return {
      gpuHours: Math.round(gpuHours * 100) / 100,
      gpuModels: this.gpuFormattingService.formatModelNames(usage.flatMap(({ gpuModels }) => gpuModels))
    };
  }
}
