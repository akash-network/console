import type { DeploymentInfo } from "@akashnetwork/http-sdk";
import { subMinutes } from "date-fns";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CloudflareDnsService, RepointResult } from "@src/cloudflare/services/cloudflare-dns/cloudflare-dns.service";
import type { TxService } from "@src/core";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import type { SdlService } from "@src/deployment/services/sdl/sdl.service";
import { ingressLabelOf } from "@src/failover/lib/ingress-label/ingress-label";
import type { DnsChange } from "@src/failover/model-schemas";
import type { DeploymentFailoverOutput, DeploymentFailoverRepository } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import type { FailoverNotifierService } from "@src/failover/services/failover-notifier/failover-notifier.service";
import type { ProviderService } from "@src/provider/services/provider/provider.service";
import { FailoverDnsService } from "./failover-dns.service";

import { createDeploymentFailover } from "@test/seeders/deployment-failover.seeder";
import { createLeaseApiResponse, type LeaseInput } from "@test/seeders/lease-api-response.seeder";
import { createLeaseStatus } from "@test/seeders/lease-status.seeder";

const NOW = new Date("2027-01-15T12:00:00Z");
const PLACEMENT = { owner: "akash1owner", dseq: "123", gseq: 1 };
const NEW_LABEL = ingressLabelOf({ ...PLACEMENT, oseq: 2, provider: "akash1new" }, "web");
const OLD_LABEL = ingressLabelOf({ ...PLACEMENT, oseq: 1, provider: "akash1old" }, "web");
const NEW_HOST = `${NEW_LABEL}.ingress.new.net`;
const PENDING: DnsChange = { domain: "app.example.com", service: "web", toHost: null, state: "pending" };

type LeaseOnChain = Pick<LeaseInput, "gseq" | "oseq" | "provider" | "state">;

describe(FailoverDnsService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("points each domain at the host of the service that answers to it, once the app runs", async () => {
    const { advance, saved, cloudflareDnsService, providerService } = setup();

    expect(await advance()).toBeUndefined();

    expect(providerService.toProviderAuth).toHaveBeenCalledWith({ walletId: 7, provider: "akash1new" }, ["status"]);
    expect(providerService.getLeaseStatus).toHaveBeenCalledWith("akash1new", "123", 1, 2, { type: "jwt", token: "jwt" });
    expect(cloudflareDnsService.repoint).toHaveBeenCalledWith("org-1", { domain: "app.example.com", toHost: NEW_HOST, fromLabels: [OLD_LABEL] });
    expect(saved()).toEqual([{ ...PENDING, toHost: NEW_HOST, state: "updated" }]);
  });

  it("tells the owner about the move once every domain is settled", async () => {
    const { advance, failoverNotifier, failover } = setup();

    await advance();

    expect(failoverNotifier.notify).toHaveBeenCalledTimes(1);
    expect(failoverNotifier.notify).toHaveBeenCalledWith(failover, "moved", [{ ...PENDING, toHost: NEW_HOST, state: "updated" }]);
  });

  it("tells the owner about a move of a deployment without its own domains", async () => {
    const { advance, failoverNotifier, failover } = setup({ sdl: null });

    await advance();

    expect(failoverNotifier.notify).toHaveBeenCalledWith(failover, "moved", []);
  });

  it("tells the owner nothing when another run settled the domains first", async () => {
    const { advance, failoverNotifier } = setup({ isSettledByAnother: true });

    expect(await advance()).toBeUndefined();

    expect(failoverNotifier.notify).not.toHaveBeenCalled();
  });

  it("carries on for a member whose account is gone, asking for the flag of the organization", async () => {
    const { service, failover, featureFlagsService, cloudflareDnsService, failoverNotifier } = setup();

    expect(await service.advance({ failoverId: failover.id, userId: null })).toBeUndefined();

    expect(featureFlagsService.isEnabledForSubject).toHaveBeenCalledWith("deployment_failover", "org-1");
    expect(cloudflareDnsService.repoint).toHaveBeenCalledTimes(1);
    expect(failoverNotifier.notify).toHaveBeenCalledTimes(1);
  });

  it("tells the owner nothing while a domain is still pending", async () => {
    const { advance, failoverNotifier } = setup({ isCloudflareDown: true });

    await advance();

    expect(failoverNotifier.notify).not.toHaveBeenCalled();
  });

  describe("when the new host isn't known yet", () => {
    it.each([
      { because: "the app isn't up", services: { web: { available: 0, uris: [NEW_HOST] } } },
      { because: "the provider names no host", services: { web: { available: 1, uris: [] } } },
      {
        because: "the provider names a host that isn't this lease's",
        services: { web: { available: 1, uris: ["attacker.example.net", `x${NEW_HOST}`, "app.example.com"] } }
      },
      { because: "the provider names something that is no hostname", services: { web: { available: 1, uris: [`${NEW_LABEL}.net/evil`, `${NEW_LABEL}.`] } } },
      { because: "the provider doesn't answer", services: undefined }
    ])("changes nothing and tries again because $because", async ({ services }) => {
      const { advance, saved, cloudflareDnsService } = setup({ services });

      expect(await advance()).toBe(30);

      expect(cloudflareDnsService.repoint).not.toHaveBeenCalled();
      expect(saved()).toEqual([PENDING]);
    });

    it("leaves the domain to its owner after an hour", async () => {
      const { advance, saved } = setup({ services: { web: { available: 0, uris: [] } }, failover: { finishedAt: subMinutes(NOW, 60) } });

      expect(await advance()).toBeUndefined();

      expect(saved()).toEqual([{ ...PENDING, state: "manual", reason: "host_unknown" }]);
    });

    it("keeps trying until the hour is over", async () => {
      const { advance } = setup({ services: { web: { available: 0, uris: [] } }, failover: { finishedAt: subMinutes(NOW, 59) } });

      expect(await advance()).toBe(30);
    });
  });

  it.each<RepointResult>(["not_connected", "domain_not_connected", "no_record", "points_elsewhere"])(
    "leaves the domain to its owner with the new host when the answer is %s",
    async result => {
      const { advance, saved } = setup({ result });

      expect(await advance()).toBeUndefined();

      expect(saved()).toEqual([{ ...PENDING, toHost: NEW_HOST, state: "manual", reason: result }]);
    }
  );

  it("writes nothing to Cloudflare once the flag is off", async () => {
    const { advance, saved, cloudflareDnsService, featureFlagsService } = setup({ isFlagOn: false });

    expect(await advance()).toBeUndefined();

    expect(featureFlagsService.isEnabledForSubject).toHaveBeenCalledWith("deployment_failover", "user-1");
    expect(cloudflareDnsService.repoint).not.toHaveBeenCalled();
    expect(saved()).toEqual([{ ...PENDING, toHost: NEW_HOST, state: "manual", reason: "turned_off" }]);
  });

  it.each([
    { state: "tries again", minutes: 1, wait: 30, expected: { state: "pending" } },
    { state: "leaves the domain to its owner after an hour", minutes: 60, wait: undefined, expected: { state: "manual", reason: "cloudflare_failed" } }
  ])("$state when Cloudflare fails", async ({ minutes, wait, expected }) => {
    const { advance, saved } = setup({ isCloudflareDown: true, failover: { finishedAt: subMinutes(NOW, minutes) } });

    expect(await advance()).toBe(wait);

    expect(saved()).toEqual([{ ...PENDING, toHost: NEW_HOST, ...expected }]);
  });

  it("settles each domain once and carries on with the rest", async () => {
    const settled: DnsChange = { domain: "done.example.com", service: "web", toHost: NEW_HOST, state: "updated" };
    const { advance, saved, cloudflareDnsService, settingRepository } = setup({ failover: { dnsChanges: [settled, PENDING] } });

    expect(await advance()).toBeUndefined();

    expect(settingRepository.findOneOfWallet).not.toHaveBeenCalled();
    expect(cloudflareDnsService.repoint).toHaveBeenCalledTimes(1);
    expect(saved()).toEqual([settled, { ...PENDING, toHost: NEW_HOST, state: "updated" }]);
  });

  it("leaves out domains of services that run on another placement, whatever the provider lists", async () => {
    const { advance, saved, cloudflareDnsService } = setup({
      sdl: sdlWith({ web: "app.example.com", api: "api.example.com" }),
      movedServices: ["web"],
      services: { web: { available: 1, uris: [NEW_HOST] }, api: { available: 1, uris: [NEW_HOST] } }
    });

    expect(await advance()).toBeUndefined();

    expect(cloudflareDnsService.repoint).toHaveBeenCalledTimes(1);
    expect(saved()).toEqual([expect.objectContaining({ domain: "app.example.com" })]);
  });

  it.each<{ listed: string; services: Record<string, { available: number; uris: string[] }>; settled: string[] }>([
    { listed: "only another service", services: { web: { available: 1, uris: [NEW_HOST] } }, settled: ["app.example.com"] },
    { listed: "no service", services: {}, settled: [] }
  ])("keeps waiting for a service the provider hasn't started yet while it lists $listed", async ({ services, settled }) => {
    const { advance, saved, failoverNotifier } = setup({
      sdl: sdlWith({ web: "app.example.com", api: "api.example.com" }),
      movedServices: ["web", "api"],
      services
    });

    expect(await advance()).toBe(30);

    expect(saved().map(({ domain }) => domain)).toEqual(["app.example.com", "api.example.com"]);
    expect(saved().flatMap(({ domain, state }) => (state === "updated" ? [domain] : []))).toEqual(settled);
    expect(failoverNotifier.notify).not.toHaveBeenCalled();
  });

  it("looks after every domain when the definition no longer says which placement runs what", async () => {
    const { advance, saved } = setup({ isSdlInvalid: true });

    expect(await advance()).toBeUndefined();

    expect(saved()).toEqual([expect.objectContaining({ domain: "app.example.com", state: "updated" })]);
  });

  describe("when the new lease is looked up on the chain", () => {
    it.each<{ because: string; lease: LeaseOnChain | null }>([
      { because: "the new provider closed it", lease: { state: "closed" } },
      { because: "the deployment is gone", lease: null },
      { because: "only a newer lease with that provider is live", lease: { oseq: 3 } },
      { because: "another provider holds it", lease: { provider: "akash1other" } },
      { because: "it belongs to another placement", lease: { gseq: 2 } }
    ])("never touches DNS nor says the app moved because $because", async ({ lease }) => {
      const { advance, saved, providerService, cloudflareDnsService, failoverNotifier } = setup({ lease });

      expect(await advance()).toBeUndefined();

      expect(providerService.getLeaseStatus).not.toHaveBeenCalled();
      expect(cloudflareDnsService.repoint).not.toHaveBeenCalled();
      expect(failoverNotifier.notify).not.toHaveBeenCalled();
      expect(saved()).toEqual([{ ...PENDING, state: "manual", reason: "lease_closed" }]);
    });

    it("still counts a lease its provider is reclaiming", async () => {
      const { advance, cloudflareDnsService } = setup({ lease: { state: "reclaiming" } });

      await advance();

      expect(cloudflareDnsService.repoint).toHaveBeenCalledTimes(1);
    });

    it("keeps what was already settled when the lease closes later", async () => {
      const settled: DnsChange = { domain: "done.example.com", service: "web", toHost: NEW_HOST, state: "updated" };
      const { advance, saved } = setup({ lease: { state: "closed" }, failover: { dnsChanges: [settled, PENDING] } });

      await advance();

      expect(saved()).toEqual([settled, { ...PENDING, state: "manual", reason: "lease_closed" }]);
    });

    it("waits while the chain doesn't answer", async () => {
      const { advance, repository, cloudflareDnsService } = setup({ isChainDown: true });

      expect(await advance()).toBe(30);

      expect(cloudflareDnsService.repoint).not.toHaveBeenCalled();
      expect(repository.saveDnsChanges).not.toHaveBeenCalled();
    });

    it("leaves the domain to its owner when the chain can't be read for an hour", async () => {
      const { advance, saved, providerService } = setup({ isChainDown: true, failover: { finishedAt: subMinutes(NOW, 60) } });

      expect(await advance()).toBeUndefined();

      expect(providerService.getLeaseStatus).not.toHaveBeenCalled();
      expect(saved()).toEqual([{ ...PENDING, state: "manual", reason: "host_unknown" }]);
    });
  });

  it.each([
    { state: "without its own domains", sdl: "services: { web: { image: nginx } }" },
    { state: "whose definition is gone", sdl: null }
  ])("asks the provider nothing for a deployment $state", async ({ sdl }) => {
    const { advance, saved, providerService, settingRepository } = setup({ sdl });

    expect(await advance()).toBeUndefined();

    expect(settingRepository.findOneOfWallet).toHaveBeenCalledWith({ userId: null, organizationId: "org-1" }, "123");
    expect(providerService.getLeaseStatus).not.toHaveBeenCalled();
    expect(saved()).toEqual([]);
  });

  describe("when the deployment moved more than once", () => {
    it("also replaces hosts of earlier leases, which a move without DNS access left in place", async () => {
      const { advance, cloudflareDnsService } = setup({
        failover: { fromProvider: "akash1middle", fromOseq: 2, toProvider: "akash1new", toOseq: 3 },
        earlier: [
          { status: "moved", fromProvider: "akash1old", fromOseq: 1, toProvider: "akash1middle", toOseq: 2 },
          { status: "cancelled", fromProvider: "akash1old", fromOseq: 1, toProvider: "akash1never", toOseq: 9 }
        ],
        services: { web: { available: 1, uris: [`${ingressLabelOf({ ...PLACEMENT, oseq: 3, provider: "akash1new" }, "web")}.new.net`] } }
      });

      await advance();

      const middleLabel = ingressLabelOf({ ...PLACEMENT, oseq: 2, provider: "akash1middle" }, "web");
      const { fromLabels } = cloudflareDnsService.repoint.mock.calls[0][1];
      expect(new Set(fromLabels)).toEqual(new Set([middleLabel, OLD_LABEL]));
    });

    it("gives up its domains once a later move has landed, which repoints them itself", async () => {
      const { advance, saved, cloudflareDnsService, failoverNotifier } = setup({ later: [{ status: "moved" }] });

      expect(await advance()).toBeUndefined();

      expect(cloudflareDnsService.repoint).not.toHaveBeenCalled();
      expect(failoverNotifier.notify).not.toHaveBeenCalled();
      expect(saved()).toEqual([{ ...PENDING, state: "manual", reason: "lease_closed" }]);
    });

    it("waits while a later move is under way", async () => {
      const { advance, cloudflareDnsService } = setup({ later: [{ status: "moving" }] });

      expect(await advance()).toBe(30);

      expect(cloudflareDnsService.repoint).not.toHaveBeenCalled();
    });

    it("carries on after a later move was called off", async () => {
      const { advance, cloudflareDnsService } = setup({ later: [{ status: "cancelled" }] });

      expect(await advance()).toBeUndefined();

      expect(cloudflareDnsService.repoint).toHaveBeenCalledTimes(1);
    });
  });

  it.each<{ state: string; failover: Partial<DeploymentFailoverOutput> }>([
    { state: "that hasn't landed", failover: { status: "moving" } },
    { state: "that failed", failover: { status: "failed" } },
    { state: "without a new provider", failover: { toProvider: null } },
    { state: "without a new order", failover: { toOseq: null } },
    { state: "without an end", failover: { finishedAt: null } },
    { state: "whose domains are settled", failover: { dnsChanges: [{ ...PENDING, state: "manual" }] } },
    { state: "that had no domains", failover: { dnsChanges: [] } }
  ])("does nothing for a move $state", async ({ failover }) => {
    const { advance, repository, cloudflareDnsService } = setup({ failover });

    expect(await advance()).toBeUndefined();

    expect(cloudflareDnsService.repoint).not.toHaveBeenCalled();
    expect(repository.saveDnsChanges).not.toHaveBeenCalled();
  });

  it("does nothing for a move that no longer exists", async () => {
    const { service } = setup();

    expect(await service.advance({ failoverId: "gone", userId: "user-1" })).toBeUndefined();
  });

  function setup(
    input: {
      failover?: Partial<DeploymentFailoverOutput>;
      later?: Partial<DeploymentFailoverOutput>[];
      earlier?: Partial<DeploymentFailoverOutput>[];
      sdl?: string | null;
      services?: Record<string, { available: number; uris: string[] }>;
      result?: RepointResult;
      isCloudflareDown?: boolean;
      isFlagOn?: boolean;
      movedServices?: string[];
      isSdlInvalid?: boolean;
      lease?: LeaseOnChain | null;
      isChainDown?: boolean;
      isSettledByAnother?: boolean;
    } = {}
  ) {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const failover = createDeploymentFailover({
      ...PLACEMENT,
      walletId: 7,
      organizationId: "org-1",
      status: "moved",
      fromProvider: "akash1old",
      fromOseq: 1,
      toProvider: "akash1new",
      toOseq: 2,
      finishedAt: subMinutes(NOW, 1),
      ...input.failover
    });
    const repository = mock<DeploymentFailoverRepository>();
    repository.findPlacementHistoryOf.mockResolvedValue([
      ...(input.later ?? []).map(later => createDeploymentFailover({ ...PLACEMENT, ...later })),
      failover,
      ...(input.earlier ?? []).map(earlier => createDeploymentFailover({ ...PLACEMENT, ...earlier }))
    ]);
    repository.settleDnsChanges.mockResolvedValue(!input.isSettledByAnother);
    const settingRepository = mock<DeploymentSettingRepository>();
    const sdl = input.sdl === undefined ? sdlWith({ web: "app.example.com" }) : input.sdl;
    settingRepository.findOneOfWallet.mockResolvedValue(mock<NonNullable<Awaited<ReturnType<DeploymentSettingRepository["findOneOfWallet"]>>>>({ sdl }));
    const reader = mock<DeploymentReaderService>();
    const { toOseq, toProvider } = failover;
    const leases =
      input.lease === null
        ? []
        : [createLeaseApiResponse({ ...PLACEMENT, oseq: toOseq ?? undefined, provider: toProvider ?? undefined, state: "active", ...input.lease }).lease];
    if (input.isChainDown) reader.findConfirmedOnChain.mockRejectedValue(new Error("down"));
    else reader.findConfirmedOnChain.mockResolvedValue({ deployment: mock<DeploymentInfo>(), leases });
    const sdlService = mock<SdlService>();
    const services = (input.movedServices ?? ["web"]).map(name => ({ name }));
    sdlService.generateManifest.mockResolvedValue(
      (input.isSdlInvalid ? { ok: false, value: [] } : { ok: true, value: { groups: [{ services }], groupSpecs: [] } }) as Awaited<
        ReturnType<SdlService["generateManifest"]>
      >
    );
    const providerService = mock<ProviderService>();
    providerService.toProviderAuth.mockResolvedValue({ type: "jwt", token: "jwt" });
    if ("services" in input && !input.services) providerService.getLeaseStatus.mockRejectedValue(new Error("unreachable"));
    else
      providerService.getLeaseStatus.mockResolvedValue(
        leaseStatusOf(input.services ?? { web: { available: 1, uris: ["app.example.com", NEW_HOST.toUpperCase()] } })
      );
    const cloudflareDnsService = mock<CloudflareDnsService>();
    if (input.isCloudflareDown) cloudflareDnsService.repoint.mockRejectedValue(new Error("down"));
    else cloudflareDnsService.repoint.mockResolvedValue(input.result ?? "updated");
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabledForSubject.mockReturnValue(input.isFlagOn ?? true);
    const failoverNotifier = mock<FailoverNotifierService>();
    const service = new FailoverDnsService(
      repository,
      settingRepository,
      reader,
      sdlService,
      providerService,
      cloudflareDnsService,
      featureFlagsService,
      failoverNotifier,
      mock<TxService>({ transaction: async <T>(run: () => Promise<T>) => await run() }),
      vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>())
    );

    return {
      service,
      advance: async () => await service.advance({ failoverId: failover.id, userId: "user-1" }),
      saved: () => [...repository.saveDnsChanges.mock.calls, ...repository.settleDnsChanges.mock.calls][0][1],
      repository,
      settingRepository,
      providerService,
      cloudflareDnsService,
      featureFlagsService,
      failoverNotifier,
      failover
    };
  }

  function leaseStatusOf(services: Record<string, { available: number; uris: string[] }>) {
    const { web, ...rest } = createLeaseStatus("web").services;

    return {
      ...createLeaseStatus(),
      services: { ...rest, ...Object.fromEntries(Object.entries(services).map(([name, service]) => [name, { ...web, ...service, name }])) }
    };
  }

  function sdlWith(domainByService: Record<string, string>) {
    return JSON.stringify({
      services: Object.fromEntries(
        Object.entries(domainByService).map(([name, domain]) => [name, { image: "nginx", expose: [{ port: 80, accept: [domain] }] }])
      )
    });
  }
});
