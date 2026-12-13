import { singleton } from "tsyringe";

import { FrozenWalletsDashboardDataResponse } from "@src/dashboard/http-schemas/frozen-wallets-dashboard-data/frozen-wallets-dashboard-data.schema";
import { FrozenWalletStatsService } from "@src/dashboard/services/frozen-wallet-stats/frozen-wallet-stats.service";

@singleton()
export class FrozenWalletsDashboardDataController {
  constructor(private readonly frozenWalletStatsService: FrozenWalletStatsService) {}

  async getDashboardData(): Promise<FrozenWalletsDashboardDataResponse> {
    return await this.frozenWalletStatsService.getDashboardData();
  }
}
