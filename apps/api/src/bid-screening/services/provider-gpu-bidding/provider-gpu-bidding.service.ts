import { z } from "@hono/zod-openapi";
import { subDays, subHours } from "date-fns";
import maxBy from "lodash/maxBy";
import uniqBy from "lodash/uniqBy";
import { inject, singleton } from "tsyringe";

import type { BidScreeningRequest } from "@src/bid-screening/http-schemas/bid-screening.schema";
import { BID_SCREENING_CONFIG, type BidScreeningConfig } from "@src/bid-screening/providers/config.provider";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import {
  type CheckedGpuModel,
  GpuBidCheckRepository,
  type PricingBotCheckHistory,
  type UserDeploymentMisses
} from "@src/deployment/repositories/gpu-bid-check/gpu-bid-check.repository";

const NOT_BIDDING_WINDOW_HOURS = 48;

const LAST_BID_WINDOW_DAYS = 30;

/** Fewer checks than this cannot tell a provider that stopped bidding from one that missed a bid window by chance. */
const MIN_CHECKS_TO_FLAG = 3;

/** Deployers steer away from a flagged provider, so with no bid to clear it the flag outlives its recovery by up to this long. */
const USER_DEPLOYMENT_MISSES_WINDOW_HOURS = 2;

const MIN_MISSED_DEPLOYMENTS_TO_FLAG = 3;

/** One account retrying a deployment nobody would bid on must not flag a provider for everyone. */
const MIN_MISSED_DEPLOYERS_TO_FLAG = 2;

/** Bounds the history query an unauthenticated request can ask for; the configure page asks for one model per gpu service. */
const MAX_REQUESTED_GPU_MODELS = 10;

const GPU_MODEL_ATTRIBUTE_KEY = /^vendor\/([^/]+)\/model\/([^/]+)/;

const ScreeningSchema = z.object({ providers: z.array(z.object({ owner: z.string() }).passthrough()) }).passthrough();

type Screening = z.infer<typeof ScreeningSchema>;

@singleton()
export class ProviderGpuBiddingService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly gpuBidCheckRepository: GpuBidCheckRepository,
    @inject(BID_SCREENING_CONFIG) private readonly config: BidScreeningConfig,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: ProviderGpuBiddingService.name });
  }

  /** Leaves the screening as it is when the history cannot be read, which the configure page treats as no provider to warn about. */
  async addBidding(screening: unknown, models: CheckedGpuModel[]): Promise<unknown> {
    const parsed = ScreeningSchema.safeParse(screening);
    if (!parsed.success || models.length > MAX_REQUESTED_GPU_MODELS) return screening;

    try {
      return await this.#addBidding(parsed.data, models);
    } catch (error) {
      this.#logger.warn({ event: "PROVIDER_GPU_BIDDING_UNAVAILABLE", error });
      return screening;
    }
  }

  async #addBidding(screening: Screening, models: CheckedGpuModel[]): Promise<Screening> {
    const now = new Date();
    const providers = screening.providers.map(({ owner }) => owner);
    const [history, silentOnUserDeployments] = await Promise.all([
      this.gpuBidCheckRepository.findPricingBotHistory({
        providers,
        models,
        since: subHours(now, NOT_BIDDING_WINDOW_HOURS),
        lastBidSince: subDays(now, LAST_BID_WINDOW_DAYS)
      }),
      this.#findProvidersSilentOnUserDeployments(providers, models, now)
    ]);
    const flaggedOnUserDeployments = this.config.PROVIDER_SILENT_ON_USER_DEPLOYMENTS_MODE === "enforce" ? silentOnUserDeployments : [];

    return {
      ...screening,
      providers: screening.providers.map(provider => ({
        ...provider,
        ...toBidding(
          history.filter(({ provider: owner }) => owner === provider.owner),
          flaggedOnUserDeployments.includes(provider.owner)
        )
      }))
    };
  }

  /** Flags no provider when the user deployments cannot be read, so the pricing-bot flag still reaches the screening. */
  async #findProvidersSilentOnUserDeployments(providers: string[], models: CheckedGpuModel[], now: Date): Promise<string[]> {
    const mode = this.config.PROVIDER_SILENT_ON_USER_DEPLOYMENTS_MODE;
    if (mode === "off") return [];

    let misses: UserDeploymentMisses[];
    try {
      misses = await this.gpuBidCheckRepository.findUserDeploymentMissesSinceLastBid({
        providers,
        models,
        since: subHours(now, USER_DEPLOYMENT_MISSES_WINDOW_HOURS)
      });
    } catch (error) {
      this.#logger.warn({ event: "USER_DEPLOYMENT_MISSES_UNAVAILABLE", error });
      return [];
    }
    const silent = providers.filter(provider => isSilentOnUserDeployments(misses.filter(({ provider: owner }) => owner === provider)));
    if (silent.length) this.#logger.info({ event: "PROVIDERS_SILENT_ON_USER_DEPLOYMENTS", providers: silent, models, mode });

    return silent;
  }
}

export function findRequestedGpuModels({ resources }: BidScreeningRequest): CheckedGpuModel[] {
  const models = resources.filter(({ resource }) => resource.gpu.units.val > 0n).flatMap(({ resource }) => findPinnedGpuModels(resource.gpu.attributes ?? []));

  return uniqBy(models, ({ vendor, model }) => `${vendor}/${model}`);
}

/** A gpu open to any model, or to a wildcard name, can be served with models no check covers, so it names none to flag on. */
function findPinnedGpuModels(attributes: Array<{ key: string; value: string }>): CheckedGpuModel[] {
  const models = attributes.filter(({ value }) => value === "true").map(({ key }) => toCheckedGpuModel(key));
  const pinned = models.filter(model => model !== null);
  return pinned.length === models.length ? pinned : [];
}

function toCheckedGpuModel(key: string): CheckedGpuModel | null {
  const match = GPU_MODEL_ATTRIBUTE_KEY.exec(key);
  return match && !match[2].includes("*") ? { vendor: match[1], model: match[2] } : null;
}

/** A bid on any requested model keeps the provider unflagged, since it can serve the request with that one. */
function toBidding(history: PricingBotCheckHistory[], isFlaggedOnUserDeployments: boolean) {
  const lastBidAt = maxBy(
    history.flatMap(({ lastBidAt }) => (lastBidAt ? [lastBidAt] : [])),
    date => date.getTime()
  );

  return {
    isNotBidding: isSilentOnChecks(history) || isFlaggedOnUserDeployments,
    lastCheckBidAt: lastBidAt?.toISOString() ?? null
  };
}

function isSilentOnChecks(history: PricingBotCheckHistory[]): boolean {
  return history.some(wasListedOnEnoughChecks) && !history.some(({ bidSinceCutoff }) => bidSinceCutoff);
}

function isSilentOnUserDeployments(misses: UserDeploymentMisses[]): boolean {
  return misses.some(missedEnoughDeployments) && !misses.some(model => model.bidSinceCutoff && !missedEnoughDeployments(model));
}

function missedEnoughDeployments({ missedDeployments, missedDeployers }: UserDeploymentMisses): boolean {
  return missedDeployments >= MIN_MISSED_DEPLOYMENTS_TO_FLAG && missedDeployers >= MIN_MISSED_DEPLOYERS_TO_FLAG;
}

function wasListedOnEnoughChecks({ checks, screenedChecks }: PricingBotCheckHistory): boolean {
  return checks >= MIN_CHECKS_TO_FLAG && screenedChecks === checks;
}
