import { DepositAuthorization } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { MsgGrant } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { chunk } from "lodash";
import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import {
  type DepositGrant,
  findLastTrialHeightBetween,
  findRepeatedLimitGrants,
  findTrialPeriods,
  type TrialPeriod
} from "@src/dashboard/lib/trial-periods/trial-periods";
import { type GrantMessage, GrantMessageRepository } from "@src/dashboard/repositories/grant-message/grant-message.repository";
import { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { TrialCreditSpendOfDayService } from "@src/dashboard/services/trial-credit-spend-of-day/trial-credit-spend-of-day.service";
import { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
import { type CompletedDay, DayRepository } from "@src/gpu/repositories/day.repository";

/** Keeps each read of the grant messages to a span of the chain the index returns in a few seconds. */
const MAX_GRANT_SCAN_HEIGHT_SPAN = 400_000;

const MAX_REPEATED_LIMIT_GRANTS_PER_QUERY = 1_000;

/** Grants made before November 2025 carry the older type, which keeps its limit in the same field. */
const DEPOSIT_AUTHORIZATION_TYPE_URLS = new Set([`/${DepositAuthorization.$type}`, "/akash.deployment.v1beta3.DepositDeploymentAuthorization"]);

@singleton()
export class TrialCreditSpendBackfillService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly dayRepository: DayRepository,
    private readonly trialCreditSpendOfDayService: TrialCreditSpendOfDayService,
    private readonly grantMessageRepository: GrantMessageRepository,
    private readonly trialCreditSpendDayRepository: TrialCreditSpendDayRepository,
    private readonly deploymentRepository: DeploymentRepository,
    private readonly coreConfig: CoreConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: TrialCreditSpendBackfillService.name });
  }

  /** Console records when a trial ended only from the day that column shipped, so earlier days are told apart by the deposit grants the funding wallets made on chain. */
  async backfill({ granters, from, to, dryRun = false }: { granters: string[]; from: Date; to?: Date; dryRun?: boolean }): Promise<{ dayCount: number }> {
    const network = this.coreConfig.get("NETWORK");
    const days = await this.dayRepository.findCompletedDaysBetween(from, to);
    if (!days.length) return { dayCount: 0 };

    const trialPeriods = await this.#findTrialPeriods(granters, days[days.length - 1].lastBlockHeight);

    for (const day of days) {
      const date = day.date.toISOString().slice(0, 10);
      const uusdSpent = await this.trialCreditSpendOfDayService.sum(day, async owners => findLastTrialHeights(owners, trialPeriods, day));

      if (!dryRun) await this.trialCreditSpendDayRepository.upsert({ network, date, uusdSpent });
      this.#logger.info({ event: "TRIAL_CREDIT_SPEND_BACKFILLED", network, date, uusdSpent, dryRun });
    }

    return { dayCount: days.length };
  }

  async #findTrialPeriods(granters: string[], lastHeight: number): Promise<Map<string, TrialPeriod>> {
    const firstHeights = await Promise.all(granters.map(granter => this.grantMessageRepository.findFirstHeightOf(granter)));
    const unknownGranters = granters.filter((_, index) => firstHeights[index] === undefined);

    if (unknownGranters.length) throw new Error(`${unknownGranters.join(", ")} never appears on chain, so the wallets it put on a trial would be left out`);

    const knownFirstHeights = firstHeights.filter(height => height !== undefined);
    const grants = await this.#findGrantsOf(new Set(granters), { firstHeight: Math.min(...knownFirstHeights), lastHeight });

    if (!grants.length) throw new Error(`${granters.join(", ")} made no grant up to height ${lastHeight}, so no wallet can be told apart as on its trial`);

    return findTrialPeriods(grants, await this.#findReissuedGrants(grants));
  }

  /** A repeated limit is the same credit issued again only while the wallet has deployed nothing since the grant before it; a deployment in the block of either grant counts as one, since its place in the block is not indexed. */
  async #findReissuedGrants(grants: DepositGrant[]): Promise<Set<DepositGrant>> {
    const reissuedGrants = new Set<DepositGrant>();

    for (const repeatedLimitGrants of chunk(findRepeatedLimitGrants(grants), MAX_REPEATED_LIMIT_GRANTS_PER_QUERY)) {
      const spans = repeatedLimitGrants.map(({ grant, previousHeight }) => ({
        grant,
        owner: grant.grantee,
        firstHeight: previousHeight,
        lastHeight: grant.height
      }));
      const grantsAfterDeploying = new Set((await this.deploymentRepository.findSpansWithDeployment(spans)).map(span => span.grant));

      for (const { grant } of repeatedLimitGrants) {
        if (!grantsAfterDeploying.has(grant)) reissuedGrants.add(grant);
      }
    }

    return reissuedGrants;
  }

  async #findGrantsOf(granters: Set<string>, heights: { firstHeight: number; lastHeight: number }): Promise<DepositGrant[]> {
    const grants: DepositGrant[] = [];

    for (let firstHeight = heights.firstHeight; firstHeight <= heights.lastHeight; firstHeight += MAX_GRANT_SCAN_HEIGHT_SPAN) {
      const lastHeight = Math.min(firstHeight + MAX_GRANT_SCAN_HEIGHT_SPAN - 1, heights.lastHeight);
      const messages = await this.grantMessageRepository.findBetweenHeights({ firstHeight, lastHeight });

      for (const message of messages) {
        const grant = toGrantOf(granters, message);

        if (grant) grants.push(grant);
      }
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

function toGrantOf(granters: Set<string>, message: GrantMessage): DepositGrant | undefined {
  const { granter, grantee, grant } = MsgGrant.decode(message.data);
  if (!granters.has(granter)) return undefined;

  return {
    granter,
    grantee,
    height: message.height,
    grantedAt: message.grantedAt,
    expiresAt: grant?.expiration,
    limit: findDepositLimit(grant?.authorization)
  };
}

/** Names every coin with its denom, so two limits compare equal only when they allow the same spend; a grant fills either the list or the single limit. */
function findDepositLimit(authorization: NonNullable<MsgGrant["grant"]>["authorization"]): string | undefined {
  if (!authorization || !DEPOSIT_AUTHORIZATION_TYPE_URLS.has(authorization.typeUrl)) return undefined;

  const { spendLimit, spendLimits } = DepositAuthorization.decode(authorization.value);
  const coins = spendLimits.length ? spendLimits : spendLimit ? [spendLimit] : [];

  return coins.map(({ amount, denom }) => `${amount}${denom}`).join(",") || undefined;
}
