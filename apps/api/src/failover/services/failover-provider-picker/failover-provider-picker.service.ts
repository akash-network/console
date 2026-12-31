import type { Bid } from "@akashnetwork/http-sdk";
import { inject, singleton } from "tsyringe";

import { BidService } from "@src/bid/services/bid/bid.service";
import type { WalletInitialized } from "@src/billing/repositories";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { AUDITOR } from "@src/deployment/config/provider.config";
import { type LeasePrice, type ProviderProfile, rankFailoverBids } from "@src/failover/lib/failover-bid-ranking/failover-bid-ranking";
import { ProviderRepository } from "@src/provider/repositories/provider/provider.repository";
import { ProviderService } from "@src/provider/services/provider/provider.service";

type RegisteredProvider = Awaited<ReturnType<ProviderRepository["getProvidersByAddressesWithAttributes"]>>[number];

/** One placement of a deployment, where it runs now, and the providers that already failed it. */
export type PlacementToMove = { dseq: string; gseq: number; fromProvider: string; fromPrice: LeasePrice; excludedProviders: readonly string[] };

@singleton()
export class FailoverProviderPickerService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly bidService: BidService,
    private readonly providerRepository: ProviderRepository,
    private readonly providerService: ProviderService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: FailoverProviderPickerService.name });
  }

  /** The best bid whose provider answers right now, undefined while there is none. */
  async pick(wallet: WalletInitialized, { dseq, gseq, fromProvider, fromPrice, excludedProviders }: PlacementToMove): Promise<Bid | undefined> {
    const bids = (await this.bidService.listLeasableForWallet(wallet, dseq)).filter(({ bid }) => bid.id.gseq === gseq);
    if (!bids.length) return undefined;

    const profiles = await this.#profilesOf([...new Set([fromProvider, ...bids.map(({ bid }) => bid.id.provider)])]);
    const ranked = rankFailoverBids({
      bids,
      current: profiles.find(({ owner }) => owner === fromProvider),
      currentPrice: fromPrice,
      profiles,
      excludedProviders: [fromProvider, ...excludedProviders]
    });

    for (const bid of ranked) {
      if (await this.#isAnswering(bid.bid.id.provider)) return bid;
    }

    this.#logger.info({ event: "FAILOVER_NO_SUITABLE_BID", dseq, gseq, bidCount: bids.length, suitableCount: ranked.length });

    return undefined;
  }

  async #isAnswering(provider: string): Promise<boolean> {
    try {
      await this.providerService.assertReachable(provider);
      return true;
    } catch (error) {
      this.#logger.info({ event: "FAILOVER_PROVIDER_NOT_ANSWERING", provider, error });
      return false;
    }
  }

  async #profilesOf(owners: string[]): Promise<ProviderProfile[]> {
    return (await this.providerRepository.getProvidersByAddressesWithAttributes(owners)).map(toProfile);
  }
}

function toProfile({ owner, ipLat, ipLon, providerAttributeSignatures }: RegisteredProvider): ProviderProfile {
  return {
    owner,
    location: ipLat && ipLon ? { lat: Number(ipLat), lon: Number(ipLon) } : null,
    isAudited: (providerAttributeSignatures ?? []).some(({ auditor }) => auditor === AUDITOR)
  };
}
