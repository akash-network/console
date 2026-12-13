import { addHours } from "date-fns";
import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { ConsoleTrialCreditSpendService } from "@src/dashboard/services/console-trial-credit-spend/console-trial-credit-spend.service";
import { type CompletedDay, DayRepository } from "@src/gpu/repositories/day.repository";

const MAX_DAYS_PER_RUN = 90;

@singleton()
export class TrialCreditSpendRollupService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly dayRepository: DayRepository,
    private readonly consoleTrialCreditSpendService: ConsoleTrialCreditSpendService,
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
      const uusdSpent = await this.consoleTrialCreditSpendService.sum({ ...day, startsAt: day.date, endsAt: addHours(day.date, 24) });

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
}

function toDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}
