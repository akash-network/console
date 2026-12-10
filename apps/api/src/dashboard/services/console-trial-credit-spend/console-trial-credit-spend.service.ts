import { chunk } from "lodash";
import { singleton } from "tsyringe";

import { type UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import { StatsRepository } from "@src/dashboard/repositories/stats";
import { type SpendBlockRange, TrialCreditSpendOfDayService } from "@src/dashboard/services/trial-credit-spend-of-day/trial-credit-spend-of-day.service";

const WALLET_LOOKUP_CHUNK_SIZE = 1000;

export interface SpendWindow extends SpendBlockRange {
  startsAt: Date;
  endsAt: Date;
}

@singleton()
export class ConsoleTrialCreditSpendService {
  constructor(
    private readonly trialCreditSpendOfDayService: TrialCreditSpendOfDayService,
    private readonly userWalletRepository: UserWalletRepository,
    private readonly statsRepository: StatsRepository
  ) {}

  async sum(window: SpendWindow): Promise<number> {
    return await this.trialCreditSpendOfDayService.sum(window, owners => this.#findLastTrialHeights(owners, window));
  }

  async #findLastTrialHeights(owners: string[], window: SpendWindow): Promise<Map<string, number>> {
    const lastTrialHeights = new Map<string, number>();

    for (const addresses of chunk(owners, WALLET_LOOKUP_CHUNK_SIZE)) {
      const wallets = await this.userWalletRepository.unscoped("platform-statistics").findByAddresses(addresses);

      for (const wallet of wallets) {
        const lastTrialHeight = await this.#findLastTrialHeight(wallet, window);

        if (wallet.address && lastTrialHeight !== undefined) lastTrialHeights.set(wallet.address, lastTrialHeight);
      }
    }

    return lastTrialHeights;
  }

  /** The end of a trial is recorded just after the chain grant that ends it, so the trial covers the blocks before the first one at or after that time. */
  async #findLastTrialHeight(wallet: Pick<UserWalletOutput, "isTrialing" | "trialEndedAt">, window: SpendWindow): Promise<number | undefined> {
    if (wallet.isTrialing) return window.lastBlockHeight;
    if (!wallet.trialEndedAt || wallet.trialEndedAt < window.startsAt) return undefined;
    if (wallet.trialEndedAt > window.endsAt) return window.lastBlockHeight;

    const firstBlockAfterTrial = await this.statsRepository.findFirstBlockSince(wallet.trialEndedAt);

    return firstBlockAfterTrial ? firstBlockAfterTrial.height - 1 : window.lastBlockHeight;
  }
}
