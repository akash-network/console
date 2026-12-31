import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { LeaseRepository } from "@src/deployment/repositories/lease/lease.repository";
import type { DeploymentFailoverOutput, DeploymentFailoverRepository } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import { FailoverWatchlistService } from "./failover-watchlist.service";

import { createDeploymentFailover } from "@test/seeders/deployment-failover.seeder";

const OWNER = "akash1owner";
const PRICE = { denom: "uact", amount: "10" };

describe(FailoverWatchlistService.name, () => {
  describe("findLeases", () => {
    it("names each placement's latest lease with whom it belongs to", async () => {
      const { service, leaseRepository } = setup({
        dseqs: ["1"],
        leases: [
          { dseq: "1", gseq: 1, isClosed: true },
          { dseq: "1", gseq: 2 }
        ]
      });

      expect(await service.findLeases()).toEqual([
        {
          subject: { walletId: 1, organizationId: "org-1", userId: "user-1" },
          lease: { owner: OWNER, dseq: "1", gseq: 1, oseq: 1, provider: "akash1provider", price: PRICE },
          isClosed: true
        },
        expect.objectContaining({ lease: expect.objectContaining({ gseq: 2 }), isClosed: false })
      ]);
      expect(leaseRepository.findLatestLeasesOf).toHaveBeenCalledWith([{ owner: OWNER, dseq: "1" }]);
    });

    it("leaves out deployments of members the flag is off for and those with no member", async () => {
      const { service, leaseRepository, featureFlagsService } = setup({ dseqs: ["1", "2", "3"], flaggedOff: ["user-2"], withoutUser: ["3"] });

      await service.findLeases();

      expect(featureFlagsService.isEnabledForSubject).toHaveBeenCalledWith("deployment_failover", "user-1");
      expect(leaseRepository.findLatestLeasesOf).toHaveBeenCalledWith([{ owner: OWNER, dseq: "1" }]);
    });

    it.each([
      { state: "is already moving", failover: { status: "moving", fromOseq: 1 } },
      { state: "is moving away from an earlier lease", failover: { status: "moving", fromOseq: 7 } },
      { state: "already moved away from this lease", failover: { status: "moved", fromOseq: 1 } },
      { state: "could not move away from this lease", failover: { status: "failed", outcome: "no_provider", fromOseq: 1 } },
      { state: "was closed with this lease", failover: { status: "cancelled", outcome: "deployment_closed", fromOseq: 1 } }
    ] as const)("leaves out a placement that $state", async ({ failover }) => {
      const { service } = setup({ dseqs: ["1"], leases: [{ dseq: "1", isClosed: true }], failovers: [{ dseq: "1", ...failover }] });

      expect(await service.findLeases()).toEqual([]);
    });

    it.each([
      { state: "moved away from an earlier lease", failover: { status: "moved", fromOseq: 7 } },
      { state: "could not move away from an earlier lease", failover: { status: "failed", outcome: "no_provider", fromOseq: 7 } },
      { state: "had its move called off by turning failover off", failover: { status: "cancelled", outcome: "turned_off", fromOseq: 1 } },
      { state: "had its move called off because the provider came back", failover: { status: "cancelled", outcome: "provider_back", fromOseq: 1 } }
    ] as const)("keeps watching a placement that $state", async ({ failover }) => {
      const { service } = setup({ dseqs: ["1"], leases: [{ dseq: "1", isClosed: true }], failovers: [{ dseq: "1", ...failover }] });

      expect(await service.findLeases()).toHaveLength(1);
    });

    it.each(["stores_data", "too_many_moves"] as const)("leaves out a lease left on an offline provider (%s) until the provider closes it", async outcome => {
      const failovers = [{ dseq: "1", reason: "provider_offline" as const, status: "failed" as const, outcome, fromOseq: 1 }];

      expect(await setup({ dseqs: ["1"], leases: [{ dseq: "1", isClosed: false }], failovers }).service.findLeases()).toEqual([]);
      expect(await setup({ dseqs: ["1"], leases: [{ dseq: "1", isClosed: true }], failovers }).service.findLeases()).toHaveLength(1);
    });

    it("does not try again for a closed lease that was refused for moving too often", async () => {
      const failovers = [{ dseq: "1", reason: "lease_lost" as const, status: "failed" as const, outcome: "too_many_moves" as const, fromOseq: 1 }];
      const { service } = setup({ dseqs: ["1"], leases: [{ dseq: "1", isClosed: true }], failovers });

      expect(await service.findLeases()).toEqual([]);
    });

    it("keeps watching a placement while another placement of the deployment moves", async () => {
      const { service } = setup({ dseqs: ["1"], leases: [{ dseq: "1", gseq: 1 }], failovers: [{ dseq: "1", gseq: 2, status: "moving" }] });

      expect(await service.findLeases()).toHaveLength(1);
    });
  });

  describe("findBetweenProviders", () => {
    it("names those of the deployments that are moving or watched", async () => {
      const { service } = setup({
        dseqs: ["1"],
        leases: [{ dseq: "1", isClosed: true }],
        moving: [{ dseq: "2" }, { dseq: "4" }]
      });

      const found = await service.findBetweenProviders(["1", "2", "3"].map(dseq => ({ owner: OWNER, dseq })));

      expect(found).toEqual(new Set([`${OWNER}/1`, `${OWNER}/2`]));
    });

    it("looks for moves only after the leases, so a move that starts in between is not missed", async () => {
      const { service, failoverRepository } = setup({ dseqs: ["1"], leases: [{ dseq: "1", isClosed: true }] });
      failoverRepository.findLatestOf.mockImplementation(async () => {
        const started = createDeploymentFailover({ owner: OWNER, dseq: "1", status: "moving" });
        failoverRepository.findAllMoving.mockResolvedValue([started]);
        return [started];
      });

      expect(await service.findBetweenProviders([{ owner: OWNER, dseq: "1" }])).toEqual(new Set([`${OWNER}/1`]));
    });

    it("leaves out a deployment no provider could be found for", async () => {
      const { service } = setup({
        dseqs: ["1"],
        leases: [{ dseq: "1", isClosed: true }],
        failovers: [{ dseq: "1", status: "failed", outcome: "no_provider", fromOseq: 1 }]
      });

      expect(await service.findBetweenProviders([{ owner: OWNER, dseq: "1" }])).toEqual(new Set());
    });
  });

  function setup(input: {
    dseqs?: string[];
    withoutUser?: string[];
    flaggedOff?: string[];
    leases?: { dseq: string; gseq?: number; isClosed?: boolean }[];
    failovers?: Partial<DeploymentFailoverOutput>[];
    moving?: Partial<DeploymentFailoverOutput>[];
  }) {
    const settingRepository = mock<DeploymentSettingRepository>();
    settingRepository.findWithFailoverAcrossOrganizations.mockResolvedValue(
      (input.dseqs ?? []).map(dseq => ({
        owner: OWNER,
        dseq,
        walletId: Number(dseq),
        organizationId: `org-${dseq}`,
        userId: input.withoutUser?.includes(dseq) ? null : `user-${dseq}`
      }))
    );
    const leaseRepository = mock<LeaseRepository>();
    leaseRepository.findLatestLeasesOf.mockResolvedValue(
      (input.leases ?? []).map(lease => ({ owner: OWNER, gseq: 1, oseq: 1, provider: "akash1provider", price: PRICE, isClosed: false, ...lease }))
    );
    const failoverRepository = mock<DeploymentFailoverRepository>();
    failoverRepository.findLatestOf.mockResolvedValue((input.failovers ?? []).map(failover => createDeploymentFailover({ owner: OWNER, ...failover })));
    failoverRepository.findAllMoving.mockResolvedValue((input.moving ?? []).map(failover => createDeploymentFailover({ owner: OWNER, ...failover })));
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabledForSubject.mockImplementation((_flag, userId) => !input.flaggedOff?.includes(userId));

    return {
      service: new FailoverWatchlistService(settingRepository, leaseRepository, failoverRepository, featureFlagsService),
      leaseRepository,
      failoverRepository,
      featureFlagsService
    };
  }
});
