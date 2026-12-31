import createError from "http-errors";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AuthService } from "@src/auth/services/auth.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { DeploymentSettingsOutput } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { DeploymentFailoverOutput, DeploymentFailoverRepository } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import type { DeploymentFailoverService } from "@src/failover/services/deployment-failover/deployment-failover.service";
import type { FailoverStarterService } from "@src/failover/services/failover-starter/failover-starter.service";
import type { OfflineProviderLeasesService } from "@src/failover/services/offline-provider-leases/offline-provider-leases.service";
import type { ProviderService } from "@src/provider/services/provider/provider.service";
import type { UserOutput } from "@src/user/repositories";
import type { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import { FailoverMovesService } from "./failover-moves.service";

import { createDeploymentFailover } from "@test/seeders/deployment-failover.seeder";
import { createLeaseApiResponse } from "@test/seeders/lease-api-response.seeder";
import { createInitializedUserWallet } from "@test/seeders/user-wallet.seeder";

const DSEQ = "123";
const HELD = { status: "failed", outcome: "stores_data", reason: "provider_offline", fromProvider: "akash1dark", fromOseq: 1 } as const;

describe(FailoverMovesService.name, () => {
  describe("list", () => {
    it("lists the deployment's own latest moves without anything internal", async () => {
      const move = createDeploymentFailover({
        status: "moved",
        toProvider: "akash1new",
        createdAt: new Date("2027-01-01T00:00:00Z"),
        finishedAt: new Date("2027-01-01T00:05:00Z"),
        dnsChanges: [{ domain: "a.example.com", service: "web", toHost: "x.new.net", state: "manual", reason: "no_record" }]
      });
      const { service, repository, deploymentFailoverService, wallet } = setup({ history: [move] });

      expect(await service.list(DSEQ)).toEqual({
        canMoveWithoutData: false,
        moves: [
          {
            id: move.id,
            gseq: 1,
            reason: "lease_lost",
            status: "moved",
            outcome: null,
            fromProvider: move.fromProvider,
            toProvider: "akash1new",
            startedAt: "2027-01-01T00:00:00.000Z",
            finishedAt: "2027-01-01T00:05:00.000Z",
            domains: [{ domain: "a.example.com", toHost: "x.new.net", state: "manual" }]
          }
        ]
      });
      expect(deploymentFailoverService.findOwned).toHaveBeenCalledWith(DSEQ, "read");
      expect(repository.findHistoryOf).toHaveBeenCalledWith({ owner: wallet.address, dseq: DSEQ }, 20);
    });

    it("shows a move that is still under way", async () => {
      const { service } = setup({ history: [createDeploymentFailover()] });

      expect((await service.list(DSEQ)).moves).toEqual([expect.objectContaining({ status: "moving", finishedAt: null, domains: [] })]);
    });
  });

  describe("canMoveWithoutData", () => {
    it.each(["active", "reclaiming"])("is offered while the %s lease is left on an offline provider for its data", async state => {
      const { service } = setup({ history: [createDeploymentFailover(HELD)], leases: [{ state }] });

      expect(await service.list(DSEQ)).toMatchObject({ canMoveWithoutData: true });
    });

    it.each([
      { because: "the lease is closed", leases: [{ state: "closed" }] },
      { because: "the lease is a newer one", leases: [{ oseq: 2 }] },
      { because: "the lease is with another provider", leases: [{ provider: "akash1other" }] },
      { because: "another placement holds the lease", leases: [{ gseq: 2 }] },
      { because: "the provider answers again", answering: ["akash1dark"] },
      { because: "a later move followed", newer: { status: "moving" as const } },
      { because: "it was refused for another reason", held: { outcome: "too_many_moves" as const } },
      { because: "the account is on trial", wallet: { isTrialing: true } }
    ])("is not offered because $because", async ({ leases = [{}], newer, held, wallet, answering }) => {
      const history = [...(newer ? [createDeploymentFailover(newer)] : []), createDeploymentFailover({ ...HELD, ...held })];
      const { service } = setup({ history, leases, wallet, answering });

      expect(await service.list(DSEQ)).toMatchObject({ canMoveWithoutData: false });
    });
  });

  describe("moveWithoutData", () => {
    it("starts a requested move of each placement left behind for its data", async () => {
      const { service, starter, offlineLeases, deploymentFailoverService, wallet, setting } = setup({
        history: [createDeploymentFailover(HELD), createDeploymentFailover({ ...HELD, gseq: 2 }), createDeploymentFailover({ gseq: 3, status: "moved" })],
        leases: [{ gseq: 1 }, { gseq: 2 }, { gseq: 3 }]
      });

      await service.moveWithoutData(DSEQ);

      expect(deploymentFailoverService.findOwned).toHaveBeenCalledWith(DSEQ, "update");
      expect(offlineLeases.hasOtherHost).toHaveBeenCalledWith(setting.sdl, expect.objectContaining({ gseq: 1, provider: "akash1dark" }));
      const subject = { walletId: wallet.id, organizationId: wallet.organizationId, userId: "filer-1" };
      const lease = { owner: wallet.address, dseq: DSEQ, oseq: 1, provider: "akash1dark", price: { denom: "uact", amount: "10" } };
      expect(starter.start.mock.calls).toEqual([
        [subject, { ...lease, gseq: 1 }, "requested"],
        [subject, { ...lease, gseq: 2 }, "requested"]
      ]);
    });

    it("finds a placement held back by its data however many moves another placement made since", async () => {
      const { service, starter, repository, wallet } = setup({
        history: [createDeploymentFailover({ gseq: 2, status: "moved" })],
        latest: [createDeploymentFailover(HELD), createDeploymentFailover({ gseq: 2, status: "moved" })],
        leases: [{ gseq: 1 }]
      });

      expect(await service.moveWithoutData(DSEQ)).toMatchObject({ canMoveWithoutData: true });

      expect(repository.findLatestOf).toHaveBeenCalledWith([{ owner: wallet.address, dseq: DSEQ }]);
      expect(starter.start).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ gseq: 1 }), "requested");
    });

    it("refuses a deployment that isn't held back by its data", async () => {
      const { service, starter } = setup({ history: [createDeploymentFailover({ status: "moved" })], leases: [{}] });

      await expect(service.moveWithoutData(DSEQ)).rejects.toMatchObject({ status: 409, errorCode: "failover_not_held_by_data" });

      expect(starter.start).not.toHaveBeenCalled();
    });

    it("refuses to give up the data of a deployment whose provider answers again", async () => {
      const { service, starter } = setup({ history: [createDeploymentFailover(HELD)], leases: [{}], answering: ["akash1dark"] });

      await expect(service.moveWithoutData(DSEQ)).rejects.toMatchObject({ status: 409, errorCode: "failover_not_held_by_data" });

      expect(starter.start).not.toHaveBeenCalled();
    });

    it("moves nothing when one of the placements could not run elsewhere", async () => {
      const { service, starter } = setup({
        history: [createDeploymentFailover(HELD), createDeploymentFailover({ ...HELD, gseq: 2 })],
        leases: [{ gseq: 1 }, { gseq: 2 }],
        stuckGseq: 2
      });

      await expect(service.moveWithoutData(DSEQ)).rejects.toMatchObject({ status: 409, errorCode: "failover_no_other_provider" });

      expect(starter.start).not.toHaveBeenCalled();
    });

    it("refuses a member whose account is suspended, whoever the deployment is filed under", async () => {
      const { service, caller, accountStatusGuard, starter } = setup({ history: [createDeploymentFailover(HELD)], leases: [{}] });
      accountStatusGuard.assertMaySpend.mockRejectedValue(createError(403));

      await expect(service.moveWithoutData(DSEQ)).rejects.toMatchObject({ status: 403 });

      expect(accountStatusGuard.assertMaySpend).toHaveBeenCalledWith(caller);
      expect(starter.start).not.toHaveBeenCalled();
    });

    it("refuses an account on its trial", async () => {
      const { service, starter } = setup({ history: [createDeploymentFailover(HELD)], leases: [{}], wallet: { isTrialing: true } });

      await expect(service.moveWithoutData(DSEQ)).rejects.toMatchObject({ status: 402 });

      expect(starter.start).not.toHaveBeenCalled();
    });

    it("moves a deployment whose filer is gone for the member who asks", async () => {
      const { service, starter } = setup({ history: [createDeploymentFailover(HELD)], leases: [{}], filerId: null });

      await service.moveWithoutData(DSEQ);

      expect(starter.start).toHaveBeenCalledWith(expect.objectContaining({ userId: "caller-1" }), expect.anything(), "requested");
    });
  });

  function setup(input: {
    history: DeploymentFailoverOutput[];
    latest?: DeploymentFailoverOutput[];
    leases?: { gseq?: number; oseq?: number; provider?: string; state?: string }[];
    wallet?: { isTrialing?: boolean };
    filerId?: string | null;
    stuckGseq?: number;
    answering?: string[];
  }) {
    const wallet = createInitializedUserWallet({ organizationId: "org-of-wallet", isTrialing: false, reservationId: null, ...input.wallet });
    const setting = mock<DeploymentSettingsOutput>({
      dseq: DSEQ,
      organizationId: "org-1",
      userId: input.filerId === undefined ? "filer-1" : input.filerId,
      closed: false,
      sdl: "version: '2.0'"
    });
    const leases = (input.leases ?? []).map(
      lease =>
        createLeaseApiResponse({
          owner: wallet.address,
          dseq: DSEQ,
          gseq: 1,
          oseq: 1,
          provider: "akash1dark",
          state: "active",
          price: { denom: "uact", amount: "10" },
          ...lease
        }).lease
    );
    const deploymentFailoverService = mock<DeploymentFailoverService>();
    deploymentFailoverService.findOwned.mockResolvedValue({ wallet, setting, leases });
    const repository = mock<DeploymentFailoverRepository>();
    repository.findHistoryOf.mockResolvedValue(input.history);
    repository.findLatestOf.mockResolvedValue(input.latest ?? input.history);
    const starter = mock<FailoverStarterService>();
    const offlineLeases = mock<OfflineProviderLeasesService>();
    offlineLeases.hasOtherHost.mockImplementation(async (_sdl, { gseq }) => gseq !== input.stuckGseq);
    const caller = mock<UserOutput>({ id: "caller-1" });
    const accountStatusGuard = mock<AccountStatusGuard>();
    const providerService = mock<ProviderService>();
    providerService.isUnreachable.mockImplementation(async provider => !input.answering?.includes(provider));
    const service = new FailoverMovesService(
      deploymentFailoverService,
      repository,
      starter,
      offlineLeases,
      providerService,
      accountStatusGuard,
      mock<AuthService>({ currentUser: caller }),
      vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>())
    );

    return { service, caller, accountStatusGuard, deploymentFailoverService, repository, starter, offlineLeases, wallet, setting };
  }
});
