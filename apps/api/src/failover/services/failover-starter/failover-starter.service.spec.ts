import { faker } from "@faker-js/faker";
import { subHours } from "date-fns";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { JobQueueService, TxService } from "@src/core";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type {
  DeploymentFailoverOutput,
  DeploymentFailoverRepository,
  EarlierMove
} from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import type { FailoverNotifierService } from "@src/failover/services/failover-notifier/failover-notifier.service";
import { FailoverStarterService, type LostLease } from "./failover-starter.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createDeploymentFailover } from "@test/seeders/deployment-failover.seeder";

const NOW = new Date("2027-01-15T12:00:00Z");

describe(FailoverStarterService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("records the move with its first step in one transaction", async () => {
    const { service, repository, jobQueueService, isInTransaction, subject, lease, failover } = setup();

    expect(await service.start(subject, lease, "lease_lost")).toBe(failover);

    expect(repository.start).toHaveBeenCalledWith({
      ...subject,
      owner: lease.owner,
      dseq: lease.dseq,
      gseq: lease.gseq,
      reason: "lease_lost",
      fromProvider: lease.provider,
      fromOseq: lease.oseq,
      fromPrice: lease.price,
      excludedProviders: []
    });
    expect(jobQueueService.enqueue).toHaveBeenCalledTimes(1);
    expect(isInTransaction).toEqual([true, true]);
  });

  it("holds later moves to the price the owner accepted before the first one", async () => {
    const { service, repository, subject, lease } = setup({
      earlierMoves: [earlierMove({ hoursAgo: 900, amount: "8" }), earlierMove({ hoursAgo: 48, amount: "9.9" })]
    });

    await service.start(subject, lease, "lease_lost");

    expect(repository.findEarlierMovesOf).toHaveBeenCalledWith(lease);
    expect(repository.start).toHaveBeenCalledWith(expect.objectContaining({ fromPrice: { denom: "uact", amount: "8" } }));
  });

  it("starts from the current price when the first one was in another currency", async () => {
    const { service, repository, subject, lease } = setup({ earlierMoves: [earlierMove({ hoursAgo: 48, amount: "8", denom: "uakt" })] });

    await service.start(subject, lease, "lease_lost");

    expect(repository.start).toHaveBeenCalledWith(expect.objectContaining({ fromPrice: lease.price }));
  });

  it("doesn't go back within a day to a provider the deployment left, so two can't pass it back and forth", async () => {
    const { service, repository, subject, lease } = setup({
      earlierMoves: [
        earlierMove({ hoursAgo: 24, fromProvider: "akash1longago" }),
        earlierMove({ hoursAgo: 23, fromProvider: "akash1recent" }),
        earlierMove({ hoursAgo: 1, fromProvider: "akash1recent" })
      ]
    });

    await service.start(subject, lease, "lease_lost");

    expect(repository.start).toHaveBeenCalledWith(expect.objectContaining({ excludedProviders: ["akash1recent"] }));
  });

  it("doesn't go back within a day to a provider an earlier move tried and left on the way", async () => {
    const { service, repository, subject, lease } = setup({
      earlierMoves: [
        earlierMove({ hoursAgo: 30, fromProvider: "akash1first", excludedProviders: ["akash1expired"] }),
        earlierMove({ hoursAgo: 23, fromProvider: "akash1second", excludedProviders: ["akash1first", "akash1expired", "akash1tried"] })
      ]
    });

    await service.start(subject, lease, "lease_lost");

    expect(repository.start).toHaveBeenCalledWith(expect.objectContaining({ excludedProviders: ["akash1tried", "akash1second"] }));
  });

  it("counts the day of a provider tried on the way from the end of that move", async () => {
    const { service, repository, subject, lease } = setup({
      earlierMoves: [earlierMove({ hoursAgo: 30, finishedHoursAgo: 23, fromProvider: "akash1first", excludedProviders: ["akash1tried"] })]
    });

    await service.start(subject, lease, "lease_lost");

    expect(repository.start).toHaveBeenCalledWith(expect.objectContaining({ excludedProviders: ["akash1tried"] }));
  });

  it("counts the day again for a provider that was tried anew after its first one was over", async () => {
    const { service, repository, subject, lease } = setup({
      earlierMoves: [
        earlierMove({ hoursAgo: 60, fromProvider: "akash1first", excludedProviders: ["akash1tried"] }),
        earlierMove({ hoursAgo: 2, fromProvider: "akash1second", excludedProviders: ["akash1tried"] })
      ]
    });

    await service.start(subject, lease, "lease_lost");

    expect(repository.start).toHaveBeenCalledWith(expect.objectContaining({ excludedProviders: ["akash1tried", "akash1second"] }));
  });

  it("queues no second step when the placement is already moving", async () => {
    const { service, jobQueueService, subject, lease } = setup({ isAlreadyMoving: true });

    expect(await service.start(subject, lease, "lease_lost")).toBeUndefined();

    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
  });

  it("starts a third move of the day", async () => {
    const { service, repository, subject, lease, failover } = setup({ movesToday: 2 });

    expect(await service.start(subject, lease, "lease_lost")).toBe(failover);

    expect(repository.countMovedSince).toHaveBeenCalledWith(lease, subHours(NOW, 24));
  });

  it("records a refusal instead of a fourth move in a day", async () => {
    const { service, repository, jobQueueService, subject, lease } = setup({ movesToday: 3 });

    expect(await service.start(subject, lease, "lease_lost")).toBeUndefined();

    expect(repository.start).toHaveBeenCalledTimes(1);
    expect(repository.start).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", outcome: "too_many_moves", finishedAt: NOW }));
    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
  });

  it("starts a move its owner asked for however many the day has seen", async () => {
    const { service, subject, lease, failover } = setup({ movesToday: 3 });

    expect(await service.start(subject, lease, "requested")).toBe(failover);
  });

  it.each(["too_many_moves", "stores_data"] as const)(
    "tells the owner about a move that wasn't started because of %s, together with its record",
    async outcome => {
      const { service, failoverNotifier, isInTransaction, subject, lease, failover } = setup();

      await service.recordUnmoved(subject, lease, "provider_offline", outcome);

      expect(failoverNotifier.notify).toHaveBeenCalledWith(failover, outcome);
      expect(isInTransaction).toEqual([true, true]);
    }
  );

  it("tells no one when the record already existed", async () => {
    const { service, failoverNotifier, subject, lease } = setup({ isAlreadyMoving: true });

    await service.recordUnmoved(subject, lease, "provider_offline", "stores_data");

    expect(failoverNotifier.notify).not.toHaveBeenCalled();
  });

  it("queues a step under the placement it moves, with retries", async () => {
    const { service, jobQueueService, failover } = setup();
    const { id, walletId, organizationId, userId, owner, dseq, gseq } = failover;

    await service.enqueueStep(failover);

    const [job, options] = jobQueueService.enqueue.mock.calls[0];
    expect(job.data).toEqual({ failoverId: id, walletId, organizationId, userId, owner, dseq, gseq });
    expect(options).toEqual({ singletonKey: `failover.${owner}.${dseq}.${gseq}`, retryLimit: 5, retryBackoff: true, retryDelay: 10, retryDelayMax: 60 });
  });

  it("ends a move whose member is gone, since no one's definition could be sent", async () => {
    const { service, repository, jobQueueService, failover } = setup({ failover: { userId: null } });

    await service.enqueueStep(failover);

    expect(repository.finish).toHaveBeenCalledWith(failover.id, { status: "cancelled", outcome: "turned_off" });
    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
  });

  function earlierMove(input: {
    hoursAgo: number;
    finishedHoursAgo?: number;
    amount?: string;
    denom?: string;
    fromProvider?: string;
    excludedProviders?: string[];
  }): EarlierMove {
    const { hoursAgo, finishedHoursAgo = hoursAgo, amount = "10", denom = "uact", fromProvider = "akash1earlier", excludedProviders = [] } = input;

    return { fromProvider, fromPrice: { denom, amount }, excludedProviders, createdAt: subHours(NOW, hoursAgo), finishedAt: subHours(NOW, finishedHoursAgo) };
  }

  function setup(input: { earlierMoves?: EarlierMove[]; movesToday?: number; isAlreadyMoving?: boolean; failover?: Partial<DeploymentFailoverOutput> } = {}) {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const subject = { walletId: 7, organizationId: faker.string.uuid(), userId: faker.string.uuid() };
    const lease: LostLease = {
      owner: createAkashAddress(),
      dseq: "123",
      gseq: 1,
      oseq: 1,
      provider: createAkashAddress(),
      price: { denom: "uact", amount: "10" }
    };
    const failover = createDeploymentFailover(input.failover);
    let isOpen = false;
    const isInTransaction: boolean[] = [];

    const repository = mock<DeploymentFailoverRepository>();
    repository.findEarlierMovesOf.mockResolvedValue(input.earlierMoves ?? []);
    repository.countMovedSince.mockResolvedValue(input.movesToday ?? 0);
    repository.start.mockImplementation(async () => {
      isInTransaction.push(isOpen);
      return input.isAlreadyMoving ? undefined : failover;
    });
    const jobQueueService = mock<JobQueueService>();
    jobQueueService.enqueue.mockImplementation(async () => {
      isInTransaction.push(isOpen);
      return "job-id";
    });
    const failoverNotifier = mock<FailoverNotifierService>();
    failoverNotifier.notify.mockImplementation(async () => {
      isInTransaction.push(isOpen);
    });
    const txService = mock<TxService>({
      transaction: async <T>(run: () => Promise<T>) => {
        isOpen = true;
        const result = await run();
        isOpen = false;
        return result;
      }
    });
    const service = new FailoverStarterService(
      repository,
      jobQueueService,
      txService,
      failoverNotifier,
      vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>())
    );

    return { service, repository, jobQueueService, failoverNotifier, isInTransaction, subject, lease, failover };
  }
});
