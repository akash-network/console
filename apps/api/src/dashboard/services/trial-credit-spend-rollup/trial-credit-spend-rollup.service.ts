import { chunk } from "lodash";
import { inject, singleton } from "tsyringe";

import { type UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { LeaseRepository } from "@src/deployment/repositories/lease/lease.repository";
import { type CompletedDay, DayRepository } from "@src/gpu/repositories/day.repository";

const MAX_DAYS_PER_RUN = 90;
const WALLET_LOOKUP_CHUNK_SIZE = 1000;

@singleton()
export class TrialCreditSpendRollupService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly dayRepository: DayRepository,
    private readonly leaseRepository: LeaseRepository,
    private readonly userWalletRepository: UserWalletRepository,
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
      const uusdSpent = await this.#sumTrialCreditSpend(day);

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

  async #sumTrialCreditSpend(day: CompletedDay): Promise<number> {
    const spends = await this.leaseRepository.sumSpendByOwnerBetweenHeights({
      firstHeight: day.firstBlockHeight,
      lastHeight: day.lastBlockHeight,
      aktPrice: day.aktPrice ?? 0
    });
    const uusdSpentByOwner = new Map(spends.map(spend => [spend.owner, spend.uusdSpent]));
    let uusdSpentOnTrial = 0;

    for (const owners of chunk([...uusdSpentByOwner.keys()], WALLET_LOOKUP_CHUNK_SIZE)) {
      const wallets = await this.userWalletRepository.findByAddresses(owners);

      for (const wallet of wallets) {
        if (wallet.address && wasOnTrialOn(wallet, day.date)) uusdSpentOnTrial += uusdSpentByOwner.get(wallet.address) ?? 0;
      }
    }

    return uusdSpentOnTrial;
  }
}

/** A trial that ended during the day still counts for that whole day, since spend is only known per day. */
function wasOnTrialOn(wallet: Pick<UserWalletOutput, "isTrialing" | "trialEndedAt">, dayStart: Date): boolean {
  return !!wallet.isTrialing || (!!wallet.trialEndedAt && wallet.trialEndedAt >= dayStart);
}

function toDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}
