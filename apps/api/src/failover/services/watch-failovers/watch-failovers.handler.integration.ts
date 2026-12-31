import * as fs from "node:fs";
import * as path from "node:path";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import { JOB_NAME } from "@src/core";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { BidScreeningHttpService } from "@src/deployment/services/bid-screening-http/bid-screening-http.service";
import { ProviderOutagesHttpService } from "@src/deployment/services/provider-outages-http/provider-outages-http.service";
import { DeploymentFailoverRepository } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import { AdvanceFailoverHandler } from "@src/failover/services/advance-failover/advance-failover.handler";
import { AdvanceFailover, advanceFailoverKeyFor } from "@src/failover/services/advance-failover/advance-failover.job";
import { FailoverDnsService } from "@src/failover/services/failover-dns/failover-dns.service";
import { FailoverMoveService } from "@src/failover/services/failover-move/failover-move.service";
import { UpdateFailoverDnsHandler } from "@src/failover/services/update-failover-dns/update-failover-dns.handler";
import { UpdateFailoverDns } from "@src/failover/services/update-failover-dns/update-failover-dns.job";
import { NotificationService } from "@src/notifications/services/notification/notification.service";
import { NotificationHandler } from "@src/notifications/services/notification-handler/notification.handler";
import { ProviderService } from "@src/provider/services/provider/provider.service";
import { WatchFailoversHandler } from "./watch-failovers.handler";
import { WATCH_FAILOVERS_KEY, WatchFailovers } from "./watch-failovers.job";

import { createDeployment, createDeploymentGroup, createLease, createProvider } from "@test/seeders";
import { seedDeploymentFailover } from "@test/seeders/db/deployment-failover.seeder";
import { createDseq, seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteCompletedJobs, deleteQueuedJobs, expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const STATELESS_SDL = fs.readFileSync(path.resolve(__dirname, "../../../../test/mocks/hello-world-sdl.yml"), "utf8");

const jobWorkers = useJobWorkers(() => [
  container.resolve(WatchFailoversHandler),
  container.resolve(AdvanceFailoverHandler),
  container.resolve(UpdateFailoverDnsHandler),
  container.resolve(NotificationHandler)
]);

describe(WatchFailoversHandler.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts moving a deployment whose provider closed its lease and queues the next watch, run the way a worker runs it", async () => {
    const { run, findMoves, seedWatched, moved } = await setup();
    const lost = await seedWatched({ closedHeight: 1000 });
    const running = await seedWatched({});

    await run();

    expect(await findMoves(lost)).toEqual([
      expect.objectContaining({ status: "moving", reason: "lease_lost", fromProvider: lost.provider, fromOseq: 1, userId: lost.userId })
    ]);
    expect(await findMoves(running)).toEqual([]);
    await vi.waitFor(() => expect(moved()).toHaveLength(1), { timeout: 20_000 });
    const [next] = await findJobRows(WatchFailovers[JOB_NAME], { singletonKey: WATCH_FAILOVERS_KEY, state: "created" });
    expect(new Date(next.start_after).getTime()).toBeGreaterThan(Date.now() + 30_000);
  });

  it("starts moving a deployment off a provider that has been offline for an hour and only records one that stores data", async () => {
    const { run, findMoves, seedWatched, takeOffline } = await setup();
    const stateless = await seedWatched({});
    const stateful = await seedWatched({
      sdl: STATELESS_SDL.replace("- size: 512Mi", "- { name: data, size: 1Gi, attributes: { persistent: true, class: beta3 } }")
    });
    takeOffline([stateless.provider, stateful.provider]);

    await run();

    expect(await findMoves(stateless)).toEqual([expect.objectContaining({ status: "moving", reason: "provider_offline", fromProvider: stateless.provider })]);
    expect(await findMoves(stateful)).toEqual([]);
    expect(await container.resolve(DeploymentFailoverRepository).findLatestOf([stateful])).toEqual([
      expect.objectContaining({ status: "failed", outcome: "stores_data", reason: "provider_offline" })
    ]);
  });

  it("still moves lost leases when Console can't tell which providers are offline", async () => {
    const { run, findMoves, seedWatched, failOutages } = await setup();
    const lost = await seedWatched({ closedHeight: 1000 });
    await seedWatched({});
    failOutages();

    await run();

    expect(await findMoves(lost)).toHaveLength(1);
  });

  it("moves nothing while the flag is off", async () => {
    const { run, findMoves, seedWatched } = await setup({ isFlagOn: false });
    const lost = await seedWatched({ closedHeight: 1000 });

    await run();

    expect(await findMoves(lost)).toEqual([]);
  });

  it("queues a step for a move that has none left, and none for a move that still has one", async () => {
    const { run, seedWatched, enqueue } = await setup();
    const [stalled, stepping] = [await seedWatched({}), await seedWatched({})];
    const { id: stalledId } = await seedMoving(stalled);
    const { id: steppingId } = await seedMoving(stepping);
    const steppingKey = advanceFailoverKeyFor({ ...stepping, gseq: 1 });
    await enqueue(new AdvanceFailover({ ...withoutProvider(stepping), gseq: 1, failoverId: steppingId }), {
      singletonKey: steppingKey,
      startAfter: new Date(Date.now() + 3_600_000)
    });

    await run();

    await expectJobCompleted(AdvanceFailover[JOB_NAME], { data: { failoverId: stalledId } });
    expect(await findJobRows(AdvanceFailover[JOB_NAME], { singletonKey: steppingKey })).toHaveLength(1);
  });

  it("queues the DNS update of a move that has none left, and none once its domains are settled", async () => {
    const { run, seedWatched } = await setup();
    const landed = { status: "moved", toProvider: "akash1new", toOseq: 2, finishedAt: new Date() } as const;
    const { id: stalledId } = await seedDeploymentFailover({ ...withoutProvider(await seedWatched({})), ...landed });
    const { id: withoutMemberId } = await seedDeploymentFailover({ ...withoutProvider(await seedWatched({})), ...landed, userId: null });
    const { id: settledId } = await seedDeploymentFailover({ ...withoutProvider(await seedWatched({})), ...landed, dnsChanges: [] });

    await run();

    await expectJobCompleted(UpdateFailoverDns[JOB_NAME], { data: { failoverId: stalledId } });
    await expectJobCompleted(UpdateFailoverDns[JOB_NAME], { data: { failoverId: withoutMemberId } });
    expect(await findJobRows(UpdateFailoverDns[JOB_NAME], { data: { failoverId: settledId } })).toEqual([]);
  });

  it("ends a move whose member deleted their account, so the placement is free to move again", async () => {
    const { run, findMoves, seedWatched } = await setup();
    const orphaned = await seedWatched({});
    await seedDeploymentFailover({ ...withoutProvider(orphaned), userId: null });

    await run();

    expect(await findMoves(orphaned)).toEqual([]);
  });

  it("keeps a single queued watch when a replica seeds while the next run is scheduled", async () => {
    const { enqueue } = await setup();
    await enqueue(new WatchFailovers(), { singletonKey: WATCH_FAILOVERS_KEY, startAfter: new Date(Date.now() + 3_600_000) });

    await container.resolve(WatchFailoversHandler).seedNextRun();

    expect(await findJobRows(WatchFailovers[JOB_NAME], { singletonKey: WATCH_FAILOVERS_KEY, state: "created" })).toHaveLength(1);
  });

  async function setup(input: { isFlagOn?: boolean } = {}) {
    const { enqueue, startWorkers } = await jobWorkers();
    await deleteQueuedJobs(WatchFailovers[JOB_NAME]);
    await deleteCompletedJobs(WatchFailovers[JOB_NAME]);
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabledForSubject").mockReturnValue(input.isFlagOn ?? true);
    const findOutages = vi.spyOn(container.resolve(ProviderOutagesHttpService), "findOutagesOlderThanDays").mockResolvedValue([]);
    vi.spyOn(container.resolve(NotificationService), "createNotification").mockResolvedValue(undefined);
    vi.spyOn(container.resolve(BidScreeningHttpService), "findScreenedProviders").mockResolvedValue(["akash1another"]);
    vi.spyOn(container.resolve(ProviderService), "isUnreachable").mockResolvedValue(true);
    vi.spyOn(container.resolve(FailoverDnsService), "advance").mockResolvedValue(undefined);
    const advance = vi.spyOn(container.resolve(FailoverMoveService), "advance").mockResolvedValue(undefined);

    return {
      enqueue,
      moved: () => advance.mock.calls,
      failOutages: () => findOutages.mockRejectedValue(new Error("down")),
      takeOffline: (providers: string[]) =>
        findOutages.mockResolvedValue(
          providers.map(provider => ({ provider, hostUri: "https://dark", startedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() }))
        ),
      run: async () => {
        await enqueue(new WatchFailovers(), { singletonKey: WATCH_FAILOVERS_KEY });
        await startWorkers();
        await expectJobCompleted(WatchFailovers[JOB_NAME], { state: "completed" });
      },
      findMoves: async ({ owner, dseq }: { owner: string; dseq: string }) =>
        (await container.resolve(DeploymentFailoverRepository).findAllMoving()).filter(move => move.owner === owner && move.dseq === dseq),
      seedWatched
    };
  }

  function withoutProvider({ provider: _provider, ...deployment }: Awaited<ReturnType<typeof seedWatched>>) {
    return deployment;
  }

  async function seedMoving(deployment: Awaited<ReturnType<typeof seedWatched>>) {
    return await seedDeploymentFailover(withoutProvider(deployment));
  }

  async function seedWatched({ closedHeight, sdl = STATELESS_SDL }: { closedHeight?: number; sdl?: string }) {
    const { wallet, user, address: owner } = await seedUserWithWallet();
    const dseq = createDseq();
    await seedDeploymentSetting({ userId: user.id, dseq, sdl, failoverEnabled: true });
    const provider = await createProvider();
    const deployment = await createDeployment({ owner, dseq });
    const group = await createDeploymentGroup({ deploymentId: deployment.id, owner, dseq, gseq: 1 });
    await createLease({
      deploymentId: deployment.id,
      deploymentGroupId: group.id,
      owner,
      dseq,
      gseq: 1,
      oseq: 1,
      providerAddress: provider.owner,
      closedHeight
    });

    return { owner, dseq, walletId: wallet.id, organizationId: wallet.organizationId!, userId: user.id, provider: provider.owner };
  }
});
