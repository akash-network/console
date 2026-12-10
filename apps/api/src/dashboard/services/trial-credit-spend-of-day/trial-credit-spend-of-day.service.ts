import { singleton } from "tsyringe";

import { LeaseRepository } from "@src/deployment/repositories/lease/lease.repository";
import type { CompletedDay } from "@src/gpu/repositories/day.repository";

/** Given the owners that spent on a day, answers for those on their trial that day with the last block of the day they were still on it. */
export type SpendBlockRange = Pick<CompletedDay, "firstBlockHeight" | "lastBlockHeight" | "aktPrice">;

export type FindLastTrialHeights = (owners: string[]) => Promise<Map<string, number>>;

@singleton()
export class TrialCreditSpendOfDayService {
  constructor(private readonly leaseRepository: LeaseRepository) {}

  /** A wallet whose trial ended during the day is counted up to its last trial block, so what it paid for afterwards is left out. */
  async sum(day: SpendBlockRange, findLastTrialHeights: FindLastTrialHeights): Promise<number> {
    const firstHeight = day.firstBlockHeight;
    const aktPrice = day.aktPrice ?? 0;
    const spends = await this.leaseRepository.sumSpendByOwnerBetweenHeights({ firstHeight, lastHeight: day.lastBlockHeight, aktPrice });
    const lastTrialHeights = await findLastTrialHeights(spends.map(spend => spend.owner));
    let uusdSpentOnTrial = 0;

    for (const { owner, uusdSpent } of spends) {
      const lastTrialHeight = lastTrialHeights.get(owner);

      if (lastTrialHeight === undefined) continue;
      if (lastTrialHeight >= day.lastBlockHeight) {
        uusdSpentOnTrial += uusdSpent;
        continue;
      }

      const [spendOnTrial] = await this.leaseRepository.sumSpendByOwnerBetweenHeights({ firstHeight, lastHeight: lastTrialHeight, aktPrice, owner });
      uusdSpentOnTrial += spendOnTrial?.uusdSpent ?? 0;
    }

    return uusdSpentOnTrial;
  }
}
