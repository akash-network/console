import { differenceInCalendarDays, minutesToSeconds } from "date-fns";
import { singleton } from "tsyringe";

import { Memoize } from "@src/caching/helpers";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type {
  FrozenWalletsDashboardDataResponse,
  FrozenWalletsPeriodData
} from "@src/dashboard/http-schemas/frozen-wallets-dashboard-data/frozen-wallets-dashboard-data.schema";
import type { GraphDataResponse } from "@src/dashboard/http-schemas/graph-data/graph-data.schema";
import { FrozenWalletDayRepository, type FrozenWalletDaySnapshot } from "@src/dashboard/repositories/frozen-wallet-day/frozen-wallet-day.repository";
import type { FrozenWalletGraphDataName } from "@src/dashboard/services/stats/stats.types";

const GRAPH_VALUES: Record<FrozenWalletGraphDataName, Exclude<keyof FrozenWalletsPeriodData, "date">> = {
  frozenWalletCount: "walletCount",
  frozenByOwnerWalletCount: "ownerFrozenWalletCount",
  frozenByUpgradeWalletCount: "upgradeFrozenWalletCount",
  frozenUakt: "totalUakt",
  frozenLiquidUakt: "liquidUakt",
  frozenStakedUakt: "stakedUakt",
  frozenUnbondingUakt: "unbondingUakt",
  frozenHeldUakt: "heldUakt"
};

@singleton()
export class FrozenWalletStatsService {
  constructor(
    private readonly frozenWalletDayRepository: FrozenWalletDayRepository,
    private readonly coreConfig: CoreConfigService
  ) {}

  async getDashboardData(): Promise<FrozenWalletsDashboardDataResponse> {
    const days = await this.findDays();
    const now = days.at(-1);
    const previous = days.at(-2);
    const compare = now && previous && isDayBefore(previous, now) ? previous : undefined;

    return { now: now ? toPeriodData(now) : null, compare: compare ? toPeriodData(compare) : null };
  }

  async getGraphData(dataName: FrozenWalletGraphDataName): Promise<GraphDataResponse> {
    const key = GRAPH_VALUES[dataName];
    const snapshots = (await this.findDays()).map(day => ({ date: new Date(day.date), value: toPeriodData(day)[key] }));
    const currentValue = snapshots.at(-1)?.value ?? 0;

    return { currentValue, compareValue: snapshots.at(-2)?.value ?? currentValue, snapshots };
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(1) })
  private async findDays(): Promise<FrozenWalletDaySnapshot[]> {
    return this.frozenWalletDayRepository.findAllOf(this.coreConfig.get("NETWORK"));
  }
}

function isDayBefore(day: FrozenWalletDaySnapshot, nextDay: FrozenWalletDaySnapshot): boolean {
  return differenceInCalendarDays(new Date(nextDay.date), new Date(day.date)) === 1;
}

function toPeriodData(day: FrozenWalletDaySnapshot): FrozenWalletsPeriodData {
  return {
    date: day.updatedAt.toISOString(),
    walletCount: day.walletCount,
    ownerFrozenWalletCount: day.ownerFrozenWalletCount,
    upgradeFrozenWalletCount: day.walletCount - day.ownerFrozenWalletCount,
    totalUakt: day.liquidUakt + day.stakedUakt + day.unbondingUakt + day.heldUakt,
    liquidUakt: day.liquidUakt,
    stakedUakt: day.stakedUakt,
    unbondingUakt: day.unbondingUakt,
    heldUakt: day.heldUakt
  };
}
