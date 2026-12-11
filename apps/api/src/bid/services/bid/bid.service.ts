import { Bid, BidHttpService } from "@akashnetwork/http-sdk";
import assert from "http-assert";
import { singleton } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import { UserWalletRepository } from "@src/billing/repositories";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { BlockedGpuService } from "@src/deployment/services/blocked-gpu/blocked-gpu.service";
import { bidOffersGpu } from "@src/deployment/utils/blocked-gpu/blocked-gpu";
import { ProviderRepository } from "@src/provider/repositories/provider/provider.repository";

@singleton()
export class BidService {
  constructor(
    private readonly bidHttpService: BidHttpService,
    private readonly authService: AuthService,
    private readonly userWalletRepository: UserWalletRepository,
    private readonly billingConfig: BillingConfigService,
    private readonly providerRepository: ProviderRepository,
    private readonly blockedGpuService: BlockedGpuService
  ) {}

  async list(dseq: string): Promise<Bid[]> {
    const { ability } = this.authService;

    const userWallet = await this.userWalletRepository.accessibleBy(ability, "sign").findFirst();
    assert(userWallet?.address, 404, "UserWallet Not Found");

    return await this.listForWallet({ address: userWallet.address, isTrialing: userWallet.isTrialing }, dseq);
  }

  /** What `list` answers for the request's wallet, for a job that has no request to read the wallet from. */
  async listForWallet(wallet: { address: string; isTrialing?: boolean | null }, dseq: string): Promise<Bid[]> {
    const bids = await this.bidHttpService.list(wallet.address, dseq);
    const auditedBids = await this.filterBidsByAuditedProviders(bids);

    return wallet.isTrialing ? this.filterBidsByBlockedGpuModels(auditedBids) : auditedBids;
  }

  private filterBidsByBlockedGpuModels(bids: Bid[]): Bid[] {
    if (bids.length === 0) return bids;

    if (this.blockedGpuService.isEveryGpuBlocked()) {
      return bids.filter(bid => !bidOffersGpu(bid));
    }

    if (!this.blockedGpuService.hasBlockedModels()) {
      return bids;
    }
    return bids.filter(bid => this.blockedGpuService.findInBid(bid).length === 0);
  }

  private async filterBidsByAuditedProviders(bids: Bid[]): Promise<Bid[]> {
    const allowedAuditors = this.billingConfig.get("MANAGED_WALLET_LEASE_ALLOWED_AUDITORS");

    if (!allowedAuditors || allowedAuditors.length === 0 || bids.length === 0) {
      return bids;
    }

    const providerAddresses = Array.from(new Set(bids.map(bid => bid.bid.id.provider)));
    const providers = await this.providerRepository.getProvidersByAddressesWithAttributes(providerAddresses);
    const auditedProviderAddresses = new Set(
      providers
        .filter(provider => {
          const signatures = provider.providerAttributeSignatures ?? [];
          const providerAuditors = signatures.map(signature => signature.auditor);
          return providerAuditors.some(auditor => allowedAuditors.includes(auditor));
        })
        .map(provider => provider.owner)
    );

    return bids.filter(bid => auditedProviderAddresses.has(bid.bid.id.provider));
  }
}
