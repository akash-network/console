import { MsgGrant } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { type DepositGrant, findLastTrialHeightBetween, findTrialPeriods, type TrialPeriod } from "@src/dashboard/lib/trial-periods/trial-periods";
import { type GrantMessage, GrantMessageRepository } from "@src/dashboard/repositories/grant-message/grant-message.repository";
import { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { TrialCreditSpendOfDayService } from "@src/dashboard/services/trial-credit-spend-of-day/trial-credit-spend-of-day.service";
import { type CompletedDay, DayRepository } from "@src/gpu/repositories/day.repository";

/** Keeps each read of the grant messages to a span of the chain the index returns in a few seconds. */
const MAX_GRANT_SCAN_HEIGHT_SPAN = 400_000;

@singleton()
export class TrialCreditSpendBackfillService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly dayRepository: DayRepository,
    private readonly trialCreditSpendOfDayService: TrialCreditSpendOfDayService,
    private readonly grantMessageRepository: GrantMessageRepository,
    private readonly trialCreditSpendDayRepository: TrialCreditSpendDayRepository,
    private readonly coreConfig: CoreConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: TrialCreditSpendBackfillService.name });
  }

  /** Console records when a trial ended only from the day that column shipped, so earlier days are told apart by the deposit grants the funding wallet made on chain. */
  async backfill({ granter, from, to, dryRun = false }: { granter: string; from: Date; to?: Date; dryRun?: boolean }): Promise<{ dayCount: number }> {
    const network = this.coreConfig.get("NETWORK");
    const days = await this.dayRepository.findCompletedDaysBetween(from, to);
    if (!days.length) return { dayCount: 0 };

    const trialPeriods = await this.#findTrialPeriods(granter, days[days.length - 1].lastBlockHeight);

    for (const day of days) {
      const date = day.date.toISOString().slice(0, 10);
      const uusdSpent = await this.trialCreditSpendOfDayService.sum(day, async owners => findLastTrialHeights(owners, trialPeriods, day));

      if (!dryRun) await this.trialCreditSpendDayRepository.upsert({ network, date, uusdSpent });
      this.#logger.info({ event: "TRIAL_CREDIT_SPEND_BACKFILLED", network, date, uusdSpent, dryRun });
    }

    return { dayCount: days.length };
  }

  async #findTrialPeriods(granter: string, lastHeight: number): Promise<Map<string, TrialPeriod>> {
    const firstHeight = await this.grantMessageRepository.findFirstHeightOf(granter);
    const grants = firstHeight === undefined ? [] : await this.#findGrantsOf(granter, { firstHeight, lastHeight });

    if (!grants.length) throw new Error(`${granter} made no grant up to height ${lastHeight}, so no wallet can be told apart as on its trial`);

    return findTrialPeriods(grants);
  }

  async #findGrantsOf(granter: string, heights: { firstHeight: number; lastHeight: number }): Promise<DepositGrant[]> {
    const grants: DepositGrant[] = [];

    for (let firstHeight = heights.firstHeight; firstHeight <= heights.lastHeight; firstHeight += MAX_GRANT_SCAN_HEIGHT_SPAN) {
      const lastHeight = Math.min(firstHeight + MAX_GRANT_SCAN_HEIGHT_SPAN - 1, heights.lastHeight);
      const messages = await this.grantMessageRepository.findBetweenHeights({ firstHeight, lastHeight });

      grants.push(...messages.flatMap(message => toGrantsOf(granter, message)));
    }

    return grants;
  }
}

function findLastTrialHeights(owners: string[], trialPeriods: Map<string, TrialPeriod>, day: CompletedDay): Map<string, number> {
  const heights = { firstHeight: day.firstBlockHeight, lastHeight: day.lastBlockHeight };
  const lastTrialHeights = new Map<string, number>();

  for (const owner of owners) {
    const lastTrialHeight = findLastTrialHeightBetween(trialPeriods.get(owner), heights);

    if (lastTrialHeight !== undefined) lastTrialHeights.set(owner, lastTrialHeight);
  }

  return lastTrialHeights;
}

function toGrantsOf(granter: string, message: GrantMessage): DepositGrant[] {
  const grant = MsgGrant.decode(message.data);

  return grant.granter === granter
    ? [{ grantee: grant.grantee, height: message.height, grantedAt: message.grantedAt, expiresAt: grant.grant?.expiration }]
    : [];
}
