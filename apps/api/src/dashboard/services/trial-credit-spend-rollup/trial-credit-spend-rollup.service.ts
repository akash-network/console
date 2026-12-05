import { hoursToMilliseconds } from "date-fns";
import { chunk } from "lodash";
import { inject, singleton } from "tsyringe";

import { type UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { StatsRepository } from "@src/dashboard/repositories/stats";
import { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { TrialCreditSpendOfDayService } from "@src/dashboard/services/trial-credit-spend-of-day/trial-credit-spend-of-day.service";
import { type CompletedDay, DayRepository } from "@src/gpu/repositories/day.repository";

const MAX_DAYS_PER_RUN = 90;
const WALLET_LOOKUP_CHUNK_SIZE = 1000;
const DAY_IN_MILLISECONDS = hoursToMilliseconds(24);

@singleton()
export class TrialCreditSpendRollupService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly dayRepository: DayRepository,
    private readonly trialCreditSpendOfDayService: TrialCreditSpendOfDayService,
    private readonly userWalletRepository: UserWalletRepository,
    private readonly statsRepository: StatsRepository,
    private readonly trialCreditSpendDayRepository: TrialCreditSpendDayRepository,
    private readonly coreConfig: CoreConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: TrialCreditSpendRollupService.name });
  }

  /** Picks up after the last stored day, so a run that was missed is caught up by the next one. */
  async rollUp({ dryRun = false }: { dryRun?: boolean } = {}): Promise<{ dayCount: number }> {
    const network = this.coreConfig.get("NETWORK");
    const days = await this.#findDaysToRollUp(network);

    for (const day of days) {
      const date = toDateOnly(day.date);
      const uusdSpent = await this.trialCreditSpendOfDayService.sum(day, owners => this.#findLastTrialHeights(owners, day));

      if (!dryRun) await this.trialCreditSpendDayRepository.upsert({ network, date, uusdSpent });
      this.#logger.info({ event: "TRIAL_CREDIT_SPEND_ROLLED_UP", network, date, uusdSpent, dryRun });
    }

    return { dayCount: days.length };
  }

  async #findDaysToRollUp(network: string): Promise<CompletedDay[]> {
    const latestDate = await this.trialCreditSpendDayRepository.findLatestDate(network);
    if (latestDate) return await this.dayRepository.findCompletedDaysAfter(new Date(latestDate), MAX_DAYS_PER_RUN);

    const latestDay = await this.dayRepository.findLatestCompletedDay();

    return latestDay ? [latestDay] : [];
  }

  async #findLastTrialHeights(owners: string[], day: CompletedDay): Promise<Map<string, number>> {
    const lastTrialHeights = new Map<string, number>();

    for (const addresses of chunk(owners, WALLET_LOOKUP_CHUNK_SIZE)) {
      const wallets = await this.userWalletRepository.findByAddresses(addresses);

      for (const wallet of wallets) {
        const lastTrialHeight = await this.#findLastTrialHeight(wallet, day);

        if (wallet.address && lastTrialHeight !== undefined) lastTrialHeights.set(wallet.address, lastTrialHeight);
      }
    }

    return lastTrialHeights;
  }

  /** The end of a trial is recorded just after the chain grant that ends it, so the trial covers the blocks before the first one at or after that time. */
  async #findLastTrialHeight(wallet: Pick<UserWalletOutput, "isTrialing" | "trialEndedAt">, day: CompletedDay): Promise<number | undefined> {
    if (wallet.isTrialing) return day.lastBlockHeight;
    if (!wallet.trialEndedAt || wallet.trialEndedAt < day.date) return undefined;
    if (wallet.trialEndedAt.getTime() >= day.date.getTime() + DAY_IN_MILLISECONDS) return day.lastBlockHeight;

    const firstBlockAfterTrial = await this.statsRepository.findFirstBlockSince(wallet.trialEndedAt);

    return firstBlockAfterTrial ? firstBlockAfterTrial.height - 1 : day.lastBlockHeight;
  }
}

function toDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}
