import type { Bid, DeploymentInfo } from "@akashnetwork/http-sdk";
import { subHours, subMinutes, subSeconds } from "date-fns";
import createError from "http-errors";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { WalletInitialized } from "@src/billing/repositories";
import type { ManagedSignerService, RpcMessageService } from "@src/billing/services";
import type { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import type { JobQueueService, TxService } from "@src/core";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import type { DeploymentWriterService } from "@src/deployment/services/deployment-writer/deployment-writer.service";
import { LEASE_CLOSED_BEFORE_MANIFEST_ERROR_CODE, type LeaseService } from "@src/deployment/services/lease/lease.service";
import type { SystemCloseActivityService } from "@src/deployment/services/system-close-activity/system-close-activity.service";
import type { DeploymentFailoverOutput, DeploymentFailoverRepository } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import type { FailoverNotifierService } from "@src/failover/services/failover-notifier/failover-notifier.service";
import type { FailoverProviderPickerService } from "@src/failover/services/failover-provider-picker/failover-provider-picker.service";
import type { ProviderService } from "@src/provider/services/provider/provider.service";
import { BID_COLLECTION_SECONDS, FailoverMoveService } from "./failover-move.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createBid } from "@test/seeders/bid.seeder";
import { createDeploymentFailover } from "@test/seeders/deployment-failover.seeder";
import { createLeaseApiResponse } from "@test/seeders/lease-api-response.seeder";

type LeaseOnChain = { provider: string; gseq?: number; oseq?: number; state?: "active" | "closed" | "reclaiming"; bseq?: number };

const NOW = new Date("2027-01-15T12:00:00Z");

const START_GROUP = { typeUrl: "start", value: {} };
const PAUSE_GROUP = { typeUrl: "pause", value: {} };
const CLOSE_LEASE = { typeUrl: "closeLease", value: {} };

describe(FailoverMoveService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does nothing for a move that is already over", async () => {
    const { advance, reader, signerService } = setup({ isOver: true });

    expect(await advance()).toBeUndefined();

    expect(reader.findConfirmedOnChain).not.toHaveBeenCalled();
    expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
  });

  describe("when the move is no longer wanted", () => {
    it.each([
      { because: "failover was turned off", setting: { failoverEnabled: false } },
      { because: "the deployment was closed", setting: { closed: true } },
      { because: "Console no longer holds its definition", setting: { sdl: null } },
      { because: "Console no longer holds its record", setting: undefined },
      { because: "the flag is off for the member", isFlagOn: false },
      { because: "the wallet was locked for abuse", wallet: { abuseLockedAt: NOW } },
      { because: "the wallet belongs to a reservation", wallet: { reservationId: "reservation-1" } },
      { because: "the wallet is on trial", wallet: { isTrialing: true } }
    ])("calls it off without signing anything because $because", async ({ because: _because, ...input }) => {
      const { advance, repository, signerService, leaseService, failover } = setup({ group: "paused", ...input });

      expect(await advance()).toBeUndefined();

      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "cancelled", outcome: "turned_off" });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(leaseService.createQueuedLeases).not.toHaveBeenCalled();
    });

    it("tells the owner when the move already left the deployment without a provider, together with the outcome", async () => {
      const { advance, failoverNotifier, failover, wasInTransaction } = setup({ isFlagOn: false });

      await advance();

      expect(failoverNotifier.notify).toHaveBeenCalledWith(expect.objectContaining({ id: failover.id, outcome: "turned_off" }), "stopped");
      expect(wasInTransaction).toEqual({ finish: true, notify: true });
    });

    it("says that only a part stopped while another placement still runs", async () => {
      const { advance, failoverNotifier } = setup({ isFlagOn: false, leases: [{ gseq: 2, provider: "akash1other" }] });

      await advance();

      expect(failoverNotifier.notify).toHaveBeenCalledWith(expect.objectContaining({ outcome: "turned_off" }), "partly_stopped");
    });

    it("tells the owner when the new provider holds a lease but was never sent the app", async () => {
      const { advance, failoverNotifier } = setup({
        isFlagOn: false,
        failover: { toProvider: "akash1new", toOseq: 2, chosenAt: NOW },
        leases: [{ provider: "akash1new", oseq: 2 }]
      });

      await advance();

      expect(failoverNotifier.notify).toHaveBeenCalledWith(expect.objectContaining({ outcome: "turned_off" }), "stopped");
    });

    it("tells no one when another run stopped the move first", async () => {
      const { advance, repository, failoverNotifier } = setup({ isFlagOn: false });
      repository.finish.mockResolvedValue(undefined);

      await advance();

      expect(failoverNotifier.notify).not.toHaveBeenCalled();
    });

    it.each([
      { because: "its provider still holds the lease", hasOldLease: true },
      { because: "the deployment is closed", deploymentState: "closed" }
    ])("tells no one when $because", async ({ because: _because, ...input }) => {
      const { advance, repository, failoverNotifier, failover } = setup({ isFlagOn: false, ...input });

      expect(await advance()).toBeUndefined();

      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "cancelled", outcome: "turned_off" });
      expect(failoverNotifier.notify).not.toHaveBeenCalled();
    });

    it("tells no one about an account locked for abuse, without asking the chain", async () => {
      const { advance, reader, failoverNotifier } = setup({ wallet: { abuseLockedAt: NOW } });

      await advance();

      expect(reader.findConfirmedOnChain).not.toHaveBeenCalled();
      expect(failoverNotifier.notify).not.toHaveBeenCalled();
    });

    it("asks for the flag of the member the deployment is filed under", async () => {
      const { advance, featureFlagsService, failover } = setup();

      await advance();

      expect(featureFlagsService.isEnabledForSubject).toHaveBeenCalledWith("deployment_failover", failover.userId);
    });

    it("carries on with a move the owner asked for while automatic failover is off", async () => {
      const { advance, signerService } = setup({ group: "paused", failover: { reason: "requested" }, setting: { failoverEnabled: false } });

      expect(await advance()).toBe(BID_COLLECTION_SECONDS);

      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalled();
    });
  });

  describe("when the chain says how the deployment stands", () => {
    it("fails the step while the chain doesn't answer", async () => {
      const { advance, repository, signerService } = setup({ isChainDown: true });

      await expect(advance()).rejects.toThrow("chain is down");

      expect(repository.finish).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it.each([
      { because: "the chain has no such deployment", isMissing: true },
      { because: "the deployment is closed", deploymentState: "closed" },
      { because: "the placement ran out of funds", group: "insufficient_funds" },
      { because: "the placement is closed", group: "closed" },
      { because: "the placement is unknown", failover: { gseq: 7 } }
    ])("calls the move off because $because", async ({ because: _because, ...input }) => {
      const { advance, repository, signerService, failover } = setup(input);

      expect(await advance()).toBeUndefined();

      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "cancelled", outcome: "deployment_closed" });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("calls the move off when the placement was leased to a provider Console did not choose", async () => {
      const { advance, repository, failover } = setup({ leases: [{ provider: createAkashAddress(), oseq: 2 }] });

      expect(await advance()).toBeUndefined();

      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "cancelled", outcome: "leased_elsewhere" });
    });

    it.each([
      { lease: "a newer lease with the provider it is leaving", leaseOf: "from", oseq: 3 },
      { lease: "a newer lease with the provider Console chose", leaseOf: "to", oseq: 3 }
    ])("never closes $lease, which someone else must have created", async ({ leaseOf, oseq }) => {
      const { advance, repository, signerService, failover } = setup({
        failover: { reason: "requested", fromProvider: "akash1from", ...chosen({ secondsAgo: 3600 }) },
        leases: [{ provider: leaseOf === "from" ? "akash1from" : "akash1chosen", oseq }]
      });

      expect(await advance()).toBeUndefined();

      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "cancelled", outcome: "leased_elsewhere" });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("calls the move off when the lost lease turns out to be active", async () => {
      const { advance, repository, signerService, failover, fromProvider } = setup({ hasOldLease: true });

      expect(await advance()).toBeUndefined();

      expect(fromProvider).toBe(failover.fromProvider);
      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "cancelled", outcome: "provider_back" });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });
  });

  describe("when the old provider still holds the lease", () => {
    it("never puts a placement up for bids while its provider is reclaiming the lease but still runs it", async () => {
      const { advance, repository, signerService, failover } = setup({
        failover: { bidsRequestedAt: subHours(NOW, 2) },
        leases: [{ provider: "akash1chosen", oseq: 2, state: "reclaiming" }]
      });

      expect(await advance()).toBeUndefined();

      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "cancelled", outcome: "leased_elsewhere" });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("leaves the lease alone once an offline provider answers again", async () => {
      const { advance, repository, signerService, providerService, failover } = setup({
        hasOldLease: true,
        isAnswering: true,
        failover: { reason: "provider_offline" }
      });

      expect(await advance()).toBeUndefined();

      expect(providerService.isUnreachable).toHaveBeenCalledWith(failover.fromProvider);
      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "cancelled", outcome: "provider_back" });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("rules an offline provider out before closing its lease, which puts the placement up for bids", async () => {
      const { advance, repository, signerService, rpcMessageService, failover, wallet } = setup({
        hasOldLease: true,
        failover: { reason: "provider_offline", excludedProviders: ["akash1earlier"] }
      });

      expect(await advance()).toBe(BID_COLLECTION_SECONDS);

      const { owner, dseq, fromProvider } = failover;
      expect(rpcMessageService.getCloseLeaseMsg).toHaveBeenCalledWith({ owner, dseq, gseq: 1, oseq: 1, provider: fromProvider, bseq: 5 });
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, [CLOSE_LEASE], { actingUserId: failover.userId });
      expect(repository.saveProgress).toHaveBeenNthCalledWith(1, failover.id, { excludedProviders: ["akash1earlier", fromProvider] });
      expect(repository.saveProgress.mock.invocationCallOrder[0]).toBeLessThan(signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]);
    });

    it("keeps the data of a deployment whose provider came back after its owner let go of it", async () => {
      const { advance, repository, signerService, failover } = setup({ hasOldLease: true, isAnswering: true, failover: { reason: "requested" } });

      expect(await advance()).toBeUndefined();

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "cancelled", outcome: "provider_back" });
    });

    it("closes the lease its owner let go of while the provider still doesn't answer", async () => {
      const { advance, signerService } = setup({ hasOldLease: true, failover: { reason: "requested" } });

      expect(await advance()).toBe(BID_COLLECTION_SECONDS);

      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(expect.anything(), [CLOSE_LEASE], expect.anything());
    });
  });

  describe("when the placement has no lease", () => {
    it("starts a placement its provider left paused and forgets any earlier choice", async () => {
      const { advance, repository, signerService, rpcMessageService, failover, wallet } = setup({ group: "paused" });

      expect(await advance()).toBe(BID_COLLECTION_SECONDS);

      expect(rpcMessageService.getStartGroupMsg).toHaveBeenCalledWith({ owner: failover.owner, dseq: failover.dseq, gseq: 1 });
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, [START_GROUP], { actingUserId: failover.userId });
      expect(repository.saveProgress).toHaveBeenCalledWith(failover.id, {
        bidsRequestedAt: expect.any(Date),
        toProvider: null,
        toOseq: null,
        toPrice: null,
        chosenAt: null
      });
    });

    it("rules out a chosen provider that closed its lease, so it can't win the next bids as well", async () => {
      const { advance, repository, signerService, failover } = setup({
        group: "paused",
        failover: { ...chosen({ secondsAgo: 5 * 60 }), excludedProviders: ["akash1earlier"] },
        leases: [{ provider: "akash1chosen", oseq: 2, state: "closed" }]
      });

      expect(await advance()).toBe(BID_COLLECTION_SECONDS);

      expect(repository.saveProgress).toHaveBeenNthCalledWith(1, failover.id, { excludedProviders: ["akash1earlier", "akash1chosen"] });
      expect(repository.saveProgress.mock.invocationCallOrder[0]).toBeLessThan(signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]);
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(expect.anything(), [START_GROUP], expect.anything());
    });

    it("counts the wait for bids from now when the placement was already open", async () => {
      const { advance, repository, picker, failover } = setup();

      expect(await advance()).toBe(BID_COLLECTION_SECONDS);

      expect(repository.saveProgress).toHaveBeenCalledWith(failover.id, { bidsRequestedAt: expect.any(Date) });
      expect(picker.pick).not.toHaveBeenCalled();
    });

    it("waits out the rest of the time providers get to bid", async () => {
      const { advance, picker } = setup({ failover: { bidsRequestedAt: subSeconds(NOW, 30) } });

      expect(await advance()).toBe(15);

      expect(picker.pick).not.toHaveBeenCalled();
    });

    it("looks again shortly while no provider suits and bids can still arrive", async () => {
      const { advance, picker, leaseService, failover, wallet } = setup({ failover: { bidsRequestedAt: subSeconds(NOW, BID_COLLECTION_SECONDS) } });

      expect(await advance()).toBe(15);

      expect(picker.pick).toHaveBeenCalledWith(wallet, failover);
      expect(leaseService.createQueuedLeases).not.toHaveBeenCalled();
    });

    it.each([
      { state: "15 minutes after the first order", startedMinutesAgo: 10, askedMinutesAgo: 10, expected: 5 * 60 },
      { state: "an hour after a later order", startedMinutesAgo: 60, askedMinutesAgo: 20, expected: 40 * 60 },
      { state: "an hour after an order made exactly 15 minutes in", startedMinutesAgo: 35, askedMinutesAgo: 20, expected: 40 * 60 }
    ])("asks for bids again only $state once the bids are gone", async ({ startedMinutesAgo, askedMinutesAgo, expected }) => {
      const { advance, picker, signerService } = setup({
        failover: { createdAt: subMinutes(NOW, startedMinutesAgo), bidsRequestedAt: subMinutes(NOW, askedMinutesAgo) }
      });

      expect(await advance()).toBe(expected);

      expect(picker.pick).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("replaces the order with a new one when it is time to ask again", async () => {
      const { advance, signerService, rpcMessageService, failover, wallet } = setup({
        failover: { createdAt: subMinutes(NOW, 15), bidsRequestedAt: subMinutes(NOW, 15) }
      });

      expect(await advance()).toBe(BID_COLLECTION_SECONDS);

      const placement = { owner: failover.owner, dseq: failover.dseq, gseq: 1 };
      expect(rpcMessageService.getPauseGroupMsg).toHaveBeenCalledWith(placement);
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, [PAUSE_GROUP, START_GROUP], { actingUserId: failover.userId });
    });
  });

  describe("when a provider suits", () => {
    it("records the choice, then leases the provider, sends it the app and finishes", async () => {
      const { advance, repository, leaseService, failover, wallet, bid } = setup({ ...bidding(), hasBid: true });

      expect(await advance()).toBeUndefined();

      const { provider, oseq } = bid.bid.id;
      expect(repository.saveProgress).toHaveBeenCalledWith(failover.id, {
        toProvider: provider,
        toOseq: oseq,
        toPrice: bid.bid.price,
        chosenAt: expect.any(Date)
      });
      expect(leaseService.createQueuedLeases).toHaveBeenCalledWith({ wallet, userId: failover.userId, assertMayStillSign: expect.any(Function) }, [
        { dseq: failover.dseq, gseq: 1, oseq, provider }
      ]);
      expect(repository.saveProgress.mock.invocationCallOrder[0]).toBeLessThan(leaseService.createQueuedLeases.mock.invocationCallOrder[0]);
      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "moved", outcome: undefined });
    });

    it("queues the update of the deployment's domains together with the outcome", async () => {
      const { advance, jobQueueService, wasInTransaction, failover } = setup({ ...bidding(), hasBid: true });

      await advance();

      const [job, options] = jobQueueService.enqueue.mock.calls[0];
      const { id: failoverId, walletId, organizationId, userId, dseq } = failover;
      expect(job).toMatchObject({ name: "UpdateFailoverDns", data: { failoverId, walletId, organizationId, userId, dseq } });
      expect(options).toEqual({ singletonKey: `failoverDns.${failoverId}`, retryLimit: 5, retryBackoff: true, retryDelay: 10, retryDelayMax: 60 });
      expect(wasInTransaction).toEqual({ finish: true, enqueue: true });
    });

    it.each([
      { failure: "the lease closed before the app was sent", error: { errorCode: LEASE_CLOSED_BEFORE_MANIFEST_ERROR_CODE }, status: 409 },
      { failure: "the provider refused the app", error: { errorCode: "provider_manifest_invalid" }, status: 422 }
    ])("rules the provider out and tries again when $failure", async ({ error, status }) => {
      const { advance, repository, leaseService, failover, bid } = setup({ ...bidding(), hasBid: true });
      leaseService.createQueuedLeases.mockRejectedValue(createError(status, "refused", error));

      expect(await advance()).toBe(15);

      expect(repository.saveProgress).toHaveBeenLastCalledWith(failover.id, { excludedProviders: [bid.bid.id.provider] });
      expect(repository.finish).not.toHaveBeenCalled();
    });

    it("keeps the provider and tries again when it could not be reached this time", async () => {
      const { advance, repository, leaseService } = setup({ ...bidding(), hasBid: true });
      leaseService.createQueuedLeases.mockRejectedValue(createError(503, "unavailable"));

      expect(await advance()).toBe(15);

      expect(repository.saveProgress).toHaveBeenCalledTimes(1);
      expect(repository.finish).not.toHaveBeenCalled();
    });

    it("sticks with a recent choice whose lease has not shown up yet, so two providers are never leased", async () => {
      const { advance, picker, leaseService, repository, failover } = setup(bidding(chosen({ secondsAgo: 60 })));

      expect(await advance()).toBeUndefined();

      expect(picker.pick).not.toHaveBeenCalled();
      expect(leaseService.createQueuedLeases).toHaveBeenCalledWith(expect.anything(), [expect.objectContaining({ oseq: 2, provider: failover.toProvider })]);
      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "moved", outcome: undefined });
    });

    it("chooses again once the lease can no longer show up", async () => {
      const { advance, picker, leaseService } = setup(bidding(chosen({ secondsAgo: 120 })));

      expect(await advance()).toBe(15);

      expect(picker.pick).toHaveBeenCalled();
      expect(leaseService.createQueuedLeases).not.toHaveBeenCalled();
    });

    it("chooses again at once when the provider it chose is ruled out", async () => {
      const { advance, picker, leaseService } = setup(bidding({ ...chosen({ secondsAgo: 1 }), excludedProviders: ["akash1chosen"] }));

      expect(await advance()).toBe(15);

      expect(picker.pick).toHaveBeenCalled();
      expect(leaseService.createQueuedLeases).not.toHaveBeenCalled();
    });
  });

  describe("when the chosen provider holds the lease", () => {
    it("sends the app again until the provider takes it", async () => {
      const { advance, leaseService, repository, failover } = setup({
        failover: chosen({ secondsAgo: 3 * 60 + 59 }),
        leases: [{ provider: "akash1chosen", oseq: 2 }]
      });

      expect(await advance()).toBeUndefined();

      expect(leaseService.createQueuedLeases).toHaveBeenCalledWith(expect.anything(), [{ dseq: failover.dseq, gseq: 1, oseq: 2, provider: "akash1chosen" }]);
      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "moved", outcome: undefined });
    });

    it("keeps the lease while the provider still has time to take the app", async () => {
      const { advance, leaseService, signerService } = setup({
        failover: chosen({ secondsAgo: 3 * 60 + 59 }),
        leases: [{ provider: "akash1chosen", oseq: 2 }]
      });
      leaseService.createQueuedLeases.mockRejectedValue(new Error("unreachable"));

      expect(await advance()).toBe(15);

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("keeps an app that runs there although an earlier step could not record it in time", async () => {
      const { advance, repository, signerService, failover } = setup({
        failover: chosen({ secondsAgo: 10 * 60 }),
        leases: [{ provider: "akash1chosen", oseq: 2 }]
      });

      expect(await advance()).toBeUndefined();

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "moved", outcome: undefined });
    });

    it.each([
      { because: "it has not taken the app for four minutes", failover: chosen({ secondsAgo: 4 * 60 }), tries: 1 },
      { because: "it was ruled out", failover: { ...chosen({ secondsAgo: 1 }), excludedProviders: ["akash1chosen"] }, tries: 0 },
      { because: "nothing says when it was chosen", failover: { ...chosen({ secondsAgo: 1 }), chosenAt: null }, tries: 1 }
    ])("gives its lease up because $because", async ({ failover, tries }) => {
      const { advance, leaseService, repository, rpcMessageService, signerService } = setup({
        failover,
        leases: [{ provider: "akash1chosen", oseq: 2 }]
      });
      leaseService.createQueuedLeases.mockRejectedValue(new Error("unreachable"));

      expect(await advance()).toBe(BID_COLLECTION_SECONDS);

      expect(leaseService.createQueuedLeases).toHaveBeenCalledTimes(tries);
      expect(repository.saveProgress).toHaveBeenNthCalledWith(1, expect.any(String), { excludedProviders: ["akash1chosen"] });
      expect(rpcMessageService.getCloseLeaseMsg).toHaveBeenCalledWith(expect.objectContaining({ provider: "akash1chosen", oseq: 2 }));
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(expect.anything(), [CLOSE_LEASE], expect.anything());
    });
  });

  describe("when no provider suited for a day", () => {
    it("closes the deployment, records why and finishes as failed", async () => {
      const { advance, writer, systemCloseActivityService, repository, failover, wallet } = setup({ failover: { createdAt: subHours(NOW, 24) } });

      expect(await advance()).toBeUndefined();

      expect(writer.close).toHaveBeenCalledWith(wallet, failover.dseq, { reason: null });
      expect(systemCloseActivityService.record).toHaveBeenCalledWith({ wallet, dseq: failover.dseq, reason: "no_lease" });
      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "failed", outcome: "no_provider" });
    });

    it.each([
      { state: "that was closed", leases: [], notice: "no_provider" },
      { state: "whose other placement still runs", leases: [{ provider: "akash1other", gseq: 2 }], notice: "still_running_elsewhere" }
    ] as const)("tells the owner of a deployment $state, together with the outcome", async ({ leases, notice }) => {
      const { advance, failoverNotifier, wasInTransaction, failover } = setup({ failover: { createdAt: subHours(NOW, 24) }, leases: [...leases] });

      await advance();

      expect(failoverNotifier.notify).toHaveBeenCalledWith(expect.objectContaining({ id: failover.id, outcome: "no_provider" }), notice);
      expect(wasInTransaction).toEqual({ finish: true, notify: true });
    });

    it("tells no one when another run finished the move first", async () => {
      const { advance, repository, failoverNotifier } = setup({ failover: { createdAt: subHours(NOW, 24) } });
      repository.finish.mockResolvedValue(undefined);

      await advance();

      expect(failoverNotifier.notify).not.toHaveBeenCalled();
    });

    it("marks the move as given up before closing the deployment", async () => {
      const { advance, repository, writer, failover } = setup({ failover: { createdAt: subHours(NOW, 24) } });

      await advance();

      expect(repository.saveProgress).toHaveBeenCalledWith(failover.id, { outcome: "no_provider" });
      expect(repository.saveProgress.mock.invocationCallOrder[0]).toBeLessThan(writer.close.mock.invocationCallOrder[0]);
    });

    it.each([
      { step: "before marking it closed", isMarkedClosed: false },
      { step: "after marking it closed", isMarkedClosed: true }
    ])("still tells the owner when an earlier run closed the deployment and failed $step", async ({ isMarkedClosed }) => {
      const { advance, repository, writer, failoverNotifier, failover } = setup({
        failover: { createdAt: subHours(NOW, 24), outcome: "no_provider" },
        deploymentState: "closed",
        setting: { closed: isMarkedClosed }
      });

      await advance();

      expect(writer.close).not.toHaveBeenCalled();
      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "failed", outcome: "no_provider" });
      expect(failoverNotifier.notify).toHaveBeenCalledWith(expect.objectContaining({ id: failover.id }), "no_provider");
    });

    it("records nothing when the owner closed the deployment first", async () => {
      const { advance, writer, systemCloseActivityService, repository } = setup({ failover: { createdAt: subHours(NOW, 24) } });
      writer.close.mockResolvedValue(false);

      await advance();

      expect(systemCloseActivityService.record).not.toHaveBeenCalled();
      expect(repository.finish).toHaveBeenCalled();
    });

    it("keeps a deployment whose other placement still runs", async () => {
      const { advance, writer, repository, failover } = setup({
        failover: { createdAt: subHours(NOW, 24) },
        leases: [{ provider: createAkashAddress(), gseq: 2 }]
      });

      expect(await advance()).toBeUndefined();

      expect(writer.close).not.toHaveBeenCalled();
      expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "failed", outcome: "no_provider" });
    });

    it("closes a deployment whose other placement's lease is closed too", async () => {
      const { advance, writer } = setup({
        failover: { createdAt: subHours(NOW, 24) },
        leases: [{ provider: createAkashAddress(), gseq: 2, state: "closed" }]
      });

      await advance();

      expect(writer.close).toHaveBeenCalled();
    });
  });

  function chosen({ secondsAgo }: { secondsAgo: number }): Partial<DeploymentFailoverOutput> {
    return { toProvider: "akash1chosen", toOseq: 2, toPrice: { denom: "uact", amount: "11" }, chosenAt: subSeconds(NOW, secondsAgo) };
  }

  function bidding(failover: Partial<DeploymentFailoverOutput> = {}) {
    return { failover: { bidsRequestedAt: subMinutes(NOW, 3), ...failover } };
  }

  function setup(
    input: {
      failover?: Partial<DeploymentFailoverOutput>;
      isOver?: boolean;
      setting?: { failoverEnabled?: boolean; closed?: boolean; sdl?: string | null };
      wallet?: Partial<WalletInitialized>;
      isFlagOn?: boolean;
      isChainDown?: boolean;
      isMissing?: boolean;
      deploymentState?: string;
      group?: string;
      hasOldLease?: boolean;
      leases?: LeaseOnChain[];
      isAnswering?: boolean;
      hasBid?: boolean;
    } = {}
  ) {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const failover = createDeploymentFailover({ createdAt: NOW, ...input.failover });
    const userId = failover.userId!;
    const { owner, dseq, fromProvider } = failover;
    const wallet = mock<WalletInitialized>({
      id: failover.walletId,
      address: owner,
      abuseLockedAt: null,
      reservationId: null,
      isTrialing: false,
      ...input.wallet
    });
    const leases = [...(input.hasOldLease ? [{ provider: fromProvider, oseq: failover.fromOseq, bseq: 5 }] : []), ...(input.leases ?? [])];
    const bid: Bid = createBid({ owner, dseq, gseq: failover.gseq, oseq: 2 });

    const repository = mock<DeploymentFailoverRepository>();
    let current = failover;
    repository.findMoving.mockResolvedValue(input.isOver ? undefined : failover);
    repository.saveProgress.mockImplementation(async (_id, progress) => (current = { ...current, ...progress }));
    const settingRepository = mock<DeploymentSettingRepository>();
    const setting = "setting" in input && !input.setting ? undefined : { failoverEnabled: true, closed: false, sdl: "version: 2.0", ...input.setting };
    settingRepository.findOneOfWallet.mockResolvedValue(setting as Awaited<ReturnType<DeploymentSettingRepository["findOneOfWallet"]>>);
    const walletReaderService = mock<WalletReaderService>();
    walletReaderService.getWalletById.mockResolvedValue(wallet);
    const reader = mock<DeploymentReaderService>();
    reader.findConfirmedOnChain.mockResolvedValue(
      input.isMissing
        ? null
        : {
            deployment: mock<DeploymentInfo>({
              deployment: { state: input.deploymentState ?? "active" },
              groups: [{ id: { owner, dseq, gseq: 1 }, state: input.group ?? "open" }] as DeploymentInfo["groups"]
            }),
            leases: leases.map(lease => createLeaseApiResponse({ owner, dseq, gseq: 1, oseq: 1, state: "active", ...lease }).lease)
          }
    );
    if (input.isChainDown) reader.findConfirmedOnChain.mockRejectedValue(new Error("chain is down"));
    const writer = mock<DeploymentWriterService>();
    writer.close.mockResolvedValue(true);
    const leaseService = mock<LeaseService>();
    const picker = mock<FailoverProviderPickerService>();
    const providerService = mock<ProviderService>();
    providerService.isUnreachable.mockResolvedValue(!input.isAnswering);
    picker.pick.mockResolvedValue(input.hasBid ? bid : undefined);
    const signerService = mock<ManagedSignerService>();
    const rpcMessageService = mock<RpcMessageService>();
    rpcMessageService.getStartGroupMsg.mockReturnValue(START_GROUP as ReturnType<RpcMessageService["getStartGroupMsg"]>);
    rpcMessageService.getPauseGroupMsg.mockReturnValue(PAUSE_GROUP as ReturnType<RpcMessageService["getPauseGroupMsg"]>);
    rpcMessageService.getCloseLeaseMsg.mockReturnValue(CLOSE_LEASE as ReturnType<RpcMessageService["getCloseLeaseMsg"]>);
    const systemCloseActivityService = mock<SystemCloseActivityService>();
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabledForSubject.mockReturnValue(input.isFlagOn ?? true);

    let isInTransaction = false;
    const wasInTransaction: Record<string, boolean> = {};
    const txService = mock<TxService>({
      transaction: async <T>(run: () => Promise<T>) => {
        isInTransaction = true;
        const result = await run();
        isInTransaction = false;
        return result;
      }
    });
    const failoverNotifier = mock<FailoverNotifierService>();
    failoverNotifier.notify.mockImplementation(async () => {
      wasInTransaction.notify = isInTransaction;
    });
    const jobQueueService = mock<JobQueueService>();
    jobQueueService.enqueue.mockImplementation(async () => {
      wasInTransaction.enqueue = isInTransaction;
      return "job-id";
    });
    repository.finish.mockImplementation(async (_id, { status, outcome = null }) => {
      wasInTransaction.finish = isInTransaction;
      return { ...current, status, outcome };
    });

    const service = new FailoverMoveService(
      repository,
      settingRepository,
      walletReaderService,
      reader,
      writer,
      leaseService,
      picker,
      providerService,
      signerService,
      rpcMessageService,
      systemCloseActivityService,
      featureFlagsService,
      jobQueueService,
      txService,
      failoverNotifier,
      vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>())
    );

    return {
      advance: async () => await service.advance({ failoverId: failover.id, userId }),
      failover,
      fromProvider,
      wallet,
      bid,
      repository,
      reader,
      writer,
      leaseService,
      picker,
      providerService,
      signerService,
      rpcMessageService,
      systemCloseActivityService,
      featureFlagsService,
      jobQueueService,
      failoverNotifier,
      wasInTransaction
    };
  }
});
