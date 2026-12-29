import type { GroupSpec } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { subMinutes } from "date-fns";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { BidScreeningHttpService } from "@src/deployment/services/bid-screening-http/bid-screening-http.service";
import type { ProviderOutagesHttpService } from "@src/deployment/services/provider-outages-http/provider-outages-http.service";
import type { SdlService } from "@src/deployment/services/sdl/sdl.service";
import type { WatchedLease } from "@src/failover/services/failover-watchlist/failover-watchlist.service";
import type { ProviderService } from "@src/provider/services/provider/provider.service";
import { OfflineProviderLeasesService } from "./offline-provider-leases.service";

const NOW = new Date("2027-01-15T12:00:00Z");
const STATELESS_SDL = sdlWith("{ size: 1Gi }");
const STATEFUL_SDL = sdlWith("[{ name: data, size: 1Gi, attributes: { persistent: true } }]");

describe(OfflineProviderLeasesService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("finds a lease whose provider has been offline for an hour, checked on the placement it runs", async () => {
    const { find, bidScreeningHttpService, sdlService, settingRepository, outagesService } = setup({ outages: { dark: 60 } });

    expect(await find([leaseOn("dark", { gseq: 2 }), leaseOn("healthy")])).toEqual(["dark"]);

    expect(outagesService.findOutagesOlderThanDays).toHaveBeenCalledWith(0);
    expect(settingRepository.findOneOfWallet).toHaveBeenCalledWith({ userId: null, organizationId: "org-1" }, "dark-dseq");
    expect(sdlService.generateManifest).toHaveBeenCalledWith(STATELESS_SDL);
    expect(bidScreeningHttpService.findScreenedProviders).toHaveBeenCalledWith({ name: "second" });
  });

  it("waits until the provider has been offline for a full hour", async () => {
    const { find } = setup({ outages: { dark: 59 } });

    expect(await find([leaseOn("dark")])).toEqual([]);
  });

  it("asks nothing when no lease is running", async () => {
    const { find, outagesService } = setup({ outages: { dark: 60 } });

    expect(await find([leaseOn("dark", { isClosed: true })])).toEqual([]);

    expect(outagesService.findOutagesOlderThanDays).not.toHaveBeenCalled();
  });

  it("leaves out leases already closed on an offline provider", async () => {
    const { find } = setup({ outages: { dark: 60 } });

    expect(await find([leaseOn("dark", { isClosed: true }), leaseOn("healthy")])).toEqual([]);
  });

  it("keeps the lease when the provider answers right now, asking it once for all its leases", async () => {
    const { find, providerService, bidScreeningHttpService } = setup({ outages: { dark: 60 }, answering: ["dark"] });

    expect(await find([leaseOn("dark"), leaseOn("dark", { gseq: 2 })])).toEqual([]);

    expect(providerService.isUnreachable).toHaveBeenCalledTimes(1);
    expect(bidScreeningHttpService.findScreenedProviders).not.toHaveBeenCalled();
  });

  it.each([
    { because: "Console no longer holds the definition", input: { sdl: null } },
    { because: "the definition is no longer valid", input: { isSdlInvalid: true } },
    { because: "no other provider could host the app", input: { hosts: ["dark"] } },
    { because: "no provider could host the app", input: { hosts: [] } },
    { because: "Console can't tell whether another provider could host the app", input: { isScreeningDown: true } }
  ])("keeps the lease because $because", async ({ input }) => {
    const { find } = setup({ outages: { dark: 60 }, ...input });

    expect(await find([leaseOn("dark")])).toEqual([]);
  });

  it("sets apart a lease whose app stores data on the provider, whoever else could host it", async () => {
    const { service, bidScreeningHttpService } = setup({ outages: { dark: 60 }, sdl: STATEFUL_SDL });
    const lease = leaseOn("dark");

    expect(await service.find([lease])).toEqual({ movable: [], storingData: [lease] });

    expect(bidScreeningHttpService.findScreenedProviders).not.toHaveBeenCalled();
  });

  it("keeps a lease on a placement the definition does not have", async () => {
    const { find } = setup({ outages: { dark: 60 } });

    expect(await find([leaseOn("dark", { gseq: 3 })])).toEqual([]);
  });

  it("still pauses for providers that went offline together less than six hours ago", async () => {
    const { find } = setup({ outages: { dark: 60, a: 354, b: 355, c: 356, d: 357, e: 358, f: 359 } });

    expect(await find([leaseOn("dark")])).toEqual([]);
  });

  it("pauses while six providers went offline within ten minutes", async () => {
    const { find, providerService, logger } = setup({ outages: { dark: 60, a: 61, b: 63, c: 65, d: 67, e: 70 } });

    expect(await find([leaseOn("dark")])).toEqual([]);

    expect(providerService.isUnreachable).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith({ event: "FAILOVER_PAUSED_BY_MASS_OUTAGE", offlineProviderCount: 6 });
  });

  it.each<{ state: string; outages: Record<string, number> }>([
    {
      state: "providers that went offline together six hours ago never came back",
      outages: { dark: 60, a: 360, b: 360, c: 361, d: 361, e: 362, f: 362 }
    },
    { state: "five providers went offline together", outages: { dark: 60, a: 61, b: 62, c: 63, d: 64 } },
    { state: "six providers went offline over more than ten minutes", outages: { dark: 60, a: 61, b: 63, c: 65, d: 67, e: 71 } }
  ])("carries on when $state", async ({ outages }) => {
    const { find } = setup({ outages });

    expect(await find([leaseOn("dark")])).toEqual(["dark"]);
  });

  function leaseOn(provider: string, overrides: { gseq?: number; isClosed?: boolean } = {}): WatchedLease {
    return {
      subject: { walletId: 1, organizationId: "org-1", userId: "user-1" },
      lease: { owner: "akash1owner", dseq: `${provider}-dseq`, gseq: overrides.gseq ?? 1, oseq: 1, provider, price: { denom: "uact", amount: "10" } },
      isClosed: overrides.isClosed ?? false
    };
  }

  function setup(input: {
    outages: Record<string, number>;
    answering?: string[];
    sdl?: string | null;
    isSdlInvalid?: boolean;
    hosts?: string[];
    isScreeningDown?: boolean;
  }) {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const outagesService = mock<ProviderOutagesHttpService>();
    outagesService.findOutagesOlderThanDays.mockResolvedValue(
      Object.entries(input.outages).map(([provider, minutes]) => ({
        provider,
        hostUri: `https://${provider}`,
        startedAt: subMinutes(NOW, minutes).toISOString()
      }))
    );
    const providerService = mock<ProviderService>();
    providerService.isUnreachable.mockImplementation(async provider => !input.answering?.includes(provider));
    const settingRepository = mock<DeploymentSettingRepository>();
    settingRepository.findOneOfWallet.mockResolvedValue(
      mock<NonNullable<Awaited<ReturnType<DeploymentSettingRepository["findOneOfWallet"]>>>>({ sdl: input.sdl === undefined ? STATELESS_SDL : input.sdl })
    );
    const sdlService = mock<SdlService>();
    const groupSpecs = [{ name: "first" }, { name: "second" }] as GroupSpec[];
    sdlService.generateManifest.mockResolvedValue(
      (input.isSdlInvalid ? { ok: false, value: [] } : { ok: true, value: { groups: [], groupSpecs } }) as Awaited<ReturnType<SdlService["generateManifest"]>>
    );
    const bidScreeningHttpService = mock<BidScreeningHttpService>();
    if (input.isScreeningDown) bidScreeningHttpService.findScreenedProviders.mockRejectedValue(new Error("down"));
    else bidScreeningHttpService.findScreenedProviders.mockResolvedValue(input.hosts ?? ["dark", "other"]);
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new OfflineProviderLeasesService(
      outagesService,
      providerService,
      settingRepository,
      sdlService,
      bidScreeningHttpService,
      vi.fn<CreateLogger>(() => logger)
    );

    return {
      service,
      find: async (watched: WatchedLease[]) => (await service.find(watched)).movable.map(({ lease }) => lease.provider),
      outagesService,
      providerService,
      settingRepository,
      sdlService,
      bidScreeningHttpService,
      logger
    };
  }
});

function sdlWith(storage: string) {
  return [
    "services: { web: { image: nginx } }",
    `profiles: { compute: { web: { resources: { storage: ${storage} } } } }`,
    "deployment: { web: { dcloud: { profile: web, count: 1 } } }"
  ].join("\n");
}
