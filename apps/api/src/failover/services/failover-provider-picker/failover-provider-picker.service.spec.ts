import type { Bid } from "@akashnetwork/http-sdk";
import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BidService } from "@src/bid/services/bid/bid.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { AUDITOR } from "@src/deployment/config/provider.config";
import type { ProviderRepository } from "@src/provider/repositories/provider/provider.repository";
import type { ProviderService } from "@src/provider/services/provider/provider.service";
import { FailoverProviderPickerService } from "./failover-provider-picker.service";

import { createInitializedUserWallet } from "@test/seeders/user-wallet.seeder";

const DSEQ = "1234567";
const PARIS = { ipLat: "48.85", ipLon: "2.35" };
const TOKYO = { ipLat: "35.67", ipLon: "139.65" };

describe(FailoverProviderPickerService.name, () => {
  it("picks the nearest provider that answers", async () => {
    const { pick } = setup({ bidders: { nearDown: PARIS, near: { ...PARIS, price: "110" }, far: { ...TOKYO, price: "50" } }, unreachable: ["nearDown"] });

    expect(await pick()).toBe("near");
  });

  it("never picks the provider the deployment is leaving, nor one that already failed it", async () => {
    const { pick } = setup({ bidders: { current: { price: "1" }, failed: { price: "2" }, other: { price: "100" } }, excludedProviders: ["failed"] });

    expect(await pick()).toBe("other");
  });

  it("looks only at bids on the placement being moved", async () => {
    const { pick } = setup({ bidders: { otherPlacement: { gseq: 2, price: "1" }, samePlacement: {} } });

    expect(await pick()).toBe("samePlacement");
  });

  it("keeps an audited deployment on audited providers", async () => {
    const { pick } = setup({ bidders: { unaudited: { auditor: "akash1someoneelse", price: "1" }, audited: {} } });

    expect(await pick()).toBe("audited");
  });

  it("puts a provider without a known location last", async () => {
    const { pick } = setup({ bidders: { unplaced: { ipLat: null, price: "1" }, halfPlaced: { ...PARIS, ipLon: null, price: "1" }, far: TOKYO } });

    expect(await pick()).toBe("far");
  });

  it("picks nothing when no suitable provider answers", async () => {
    const { pick } = setup({ bidders: { down: {} }, unreachable: ["down"] });

    expect(await pick()).toBeUndefined();
  });

  it("asks about no provider while there are no bids", async () => {
    const { pick, providerRepository } = setup({ bidders: {} });

    expect(await pick()).toBeUndefined();
    expect(providerRepository.getProvidersByAddressesWithAttributes).not.toHaveBeenCalled();
  });

  type Bidder = { ipLat?: string | null; ipLon?: string | null; price?: string; gseq?: number; auditor?: string };

  function setup(input: { bidders: Record<string, Bidder>; unreachable?: string[]; excludedProviders?: string[] }) {
    const wallet = createInitializedUserWallet();
    const bidService = mock<BidService>();
    bidService.listLeasableForWallet.mockResolvedValue(
      Object.entries(input.bidders).map(([provider, { price = "100", gseq = 1 }]) =>
        mock<Bid>({ bid: { id: { provider, gseq, dseq: DSEQ } as Bid["bid"]["id"], state: "open", price: { denom: "uact", amount: price } } as Bid["bid"] })
      )
    );
    const registered: Record<string, Bidder> = { ...input.bidders, current: PARIS };
    const providerRepository = mock<ProviderRepository>();
    providerRepository.getProvidersByAddressesWithAttributes.mockImplementation(
      async owners =>
        owners.map(owner => {
          const { ipLat = PARIS.ipLat, ipLon = PARIS.ipLon, auditor = AUDITOR } = registered[owner];
          return { owner, ipLat, ipLon, providerAttributeSignatures: [{ auditor }] };
        }) as never
    );
    const providerService = mock<ProviderService>();
    providerService.assertReachable.mockImplementation(async provider => {
      if (input.unreachable?.includes(provider)) throw new Error(faker.lorem.sentence());
    });
    const service = new FailoverProviderPickerService(bidService, providerRepository, providerService, () => mock<ReturnType<CreateLogger>>());
    const placement = {
      dseq: DSEQ,
      gseq: 1,
      fromProvider: "current",
      fromPrice: { denom: "uact", amount: "100" },
      excludedProviders: input.excludedProviders ?? []
    };

    return { pick: async () => (await service.pick(wallet, placement))?.bid.id.provider, providerRepository };
  }
});
