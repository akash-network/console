import { faker } from "@faker-js/faker";
import { container } from "tsyringe";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { CHAIN_DB } from "@src/chain";
import { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import {
  ChainIndexerGpuDeploymentBidsService,
  type IndexedGpuDeployment
} from "@src/chain-indexer/services/gpu-deployment-bids/chain-indexer-gpu-deployment-bids.service";
import { DeploymentRepository, type GpuDeploymentOwner } from "./deployment.repository";

import {
  createAkashAddress,
  createAkashBlock,
  createAkashMessage,
  createDay,
  createDeployment,
  createDeploymentGroup,
  createDeploymentGroupResource,
  createLease,
  createProvider,
  createTransaction
} from "@test/seeders";

const BID_TYPE = "/akash.market.v1beta5.MsgCreateBid";

/** Well above the ascending bands the GPU tests claim, so date-based blocks never collide with them. */
const BLOCK_HEIGHT_BAND = 9_000_000;

describe(DeploymentRepository.name, () => {
  describe("findAllWithGpuResources when gpu deployment bids are delegated", () => {
    it("yields chain-indexer's deployments under the chain database's deployment and day ids", async () => {
      const { repository, owner } = setup();
      const deployment = await createDeployment({ owner, dseq: faker.string.numeric(12) });
      const bidless = await createDeployment({ owner, dseq: faker.string.numeric(12) });
      const day = await createDay({ date: new Date("2031-03-04T00:00:00.000Z") });
      const data = new Uint8Array([1, 2, 3]);
      delegateTo([
        [
          { owner, dseq: deployment.dseq, bids: [{ height: 77, placedAt: new Date("2031-03-04T15:30:00.000Z"), txHash: "AB12", type: BID_TYPE, data }] },
          { owner, dseq: bidless.dseq, bids: [] }
        ]
      ]);

      const yielded = await collect(repository.findAllWithGpuResources({ minHeight: 42 }));

      expect(yielded).toEqual([
        {
          id: deployment.id,
          owner,
          relatedMessages: [
            { height: 77, type: BID_TYPE, data, block: { dayId: day.id, datetime: new Date("2031-03-04T15:30:00.000Z") }, transaction: { hash: "AB12" } }
          ]
        },
        { id: bidless.id, owner, relatedMessages: [] }
      ]);
    });

    it("asks chain-indexer from the given height and yields every page", async () => {
      const { repository, owner } = setup();
      const first = await createDeployment({ owner, dseq: faker.string.numeric(12) });
      const second = await createDeployment({ owner, dseq: faker.string.numeric(12) });
      const { listPages } = delegateTo([[{ owner, dseq: first.dseq, bids: [] }], [], [{ owner, dseq: second.dseq, bids: [] }]]);

      const yielded = await collect(repository.findAllWithGpuResources({ minHeight: 42 }));

      expect(yielded.map(d => d.id)).toEqual([first.id, second.id]);
      expect(listPages).toHaveBeenCalledWith(42);
    });

    it("leaves out a deployment the chain database does not hold, and gives a bid on a day it does not hold no day", async () => {
      const { repository, owner } = setup();
      const deployment = await createDeployment({ owner, dseq: faker.string.numeric(12) });
      const bid = { height: 77, placedAt: new Date("2032-07-08T15:30:00.000Z"), txHash: "AB12", type: BID_TYPE, data: new Uint8Array([1]) };
      delegateTo([
        [
          { owner, dseq: faker.string.numeric(12), bids: [bid] },
          { owner: createAkashAddress(), dseq: deployment.dseq, bids: [bid] },
          { owner, dseq: deployment.dseq, bids: [bid] }
        ]
      ]);

      const yielded = await collect(repository.findAllWithGpuResources({ minHeight: 42 }));

      expect(yielded.map(d => d.id)).toEqual([deployment.id]);
      expect(yielded[0].relatedMessages[0].block.dayId).toBe("");
    });

    it("falls back to the chain database when chain-indexer fails before its first page", async () => {
      const { repository, base } = setup();
      await createAkashBlock({ height: base });
      const deployment = await seedGpuDeployment({ createdHeight: base, bidHeight: base });
      delegateTo([], { failure: new Error("chain-indexer is down") });

      const yielded = await collect(repository.findAllWithGpuResources({ minHeight: base }));

      expect(yielded.filter(d => d.id === deployment.id)).toHaveLength(1);
    });

    it("fails rather than yield a deployment twice when chain-indexer fails after a page", async () => {
      const { repository, owner } = setup();
      const deployment = await createDeployment({ owner, dseq: faker.string.numeric(12) });
      const failure = new Error("chain-indexer is down");
      delegateTo([[{ owner, dseq: deployment.dseq, bids: [] }]], { failure });

      await expect(collect(repository.findAllWithGpuResources({ minHeight: 42 }))).rejects.toBe(failure);
    });

    it("passes chain-indexer's failure before its first page on when the chain database has no legacy table to fall back on", async () => {
      const { repository, base } = setup();
      await createAkashBlock({ height: base });
      await seedGpuDeployment({ createdHeight: base, bidHeight: base });
      const failure = new Error("chain-indexer is down");
      delegateTo([], { failure, chainIndexerOnly: true });

      await expect(collect(repository.findAllWithGpuResources({ minHeight: base }))).rejects.toBe(failure);
    });

    function delegateTo(pages: IndexedGpuDeployment[][], options: { failure?: Error; chainIndexerOnly?: boolean } = {}) {
      const isEnabled = vi
        .spyOn(container.resolve(ChainIndexerDelegationService), "isEnabled")
        .mockImplementation(endpoint => endpoint === "gpuDeploymentBids");
      const isChainIndexerOnly = vi
        .spyOn(container.resolve(ChainIndexerDelegationService), "isChainIndexerOnly")
        .mockImplementation(endpoint => !!options.chainIndexerOnly && endpoint === "gpuDeploymentBids");
      const listPages = vi.spyOn(container.resolve(ChainIndexerGpuDeploymentBidsService), "listPages").mockImplementation(async function* () {
        yield* pages;
        if (options.failure) throw options.failure;
      });
      onTestFinished(() => {
        isEnabled.mockRestore();
        isChainIndexerOnly.mockRestore();
        listPages.mockRestore();
      });

      return { listPages };
    }
  });

  describe("findAllWithGpuResources", () => {
    it("yields a single-GPU deployment with its bid message", async () => {
      const { repository, base } = setup();
      await createAkashBlock({ height: base });
      const deployment = await seedGpuDeployment({ createdHeight: base, bidHeight: base });

      const yielded = await collect(repository.findAllWithGpuResources({ minHeight: base }));

      const mine = yielded.filter(d => d.id === deployment.id);
      expect(mine).toHaveLength(1);
      expect(mine[0].relatedMessages).toHaveLength(1);
      expect(mine[0].relatedMessages[0].type).toBe(BID_TYPE);
    });

    it("excludes deployments without a gpuUnits=1 resource", async () => {
      const { repository, base } = setup();
      await createAkashBlock({ height: base });
      const gpuDeployment = await seedGpuDeployment({ createdHeight: base, bidHeight: base });
      const nonGpuDeployment = await seedGpuDeployment({ createdHeight: base, bidHeight: base, gpuUnits: 2 });

      const yielded = await collect(repository.findAllWithGpuResources({ minHeight: base }));

      const ids = yielded.map(d => d.id);
      expect(ids).toContain(gpuDeployment.id);
      expect(ids).not.toContain(nonGpuDeployment.id);
    });

    it("excludes deployments created before minHeight even when they have a qualifying bid", async () => {
      const { repository, base } = setup();
      await createAkashBlock({ height: base });
      const tooOld = await seedGpuDeployment({ createdHeight: base - 1, bidHeight: base });

      const yielded = await collect(repository.findAllWithGpuResources({ minHeight: base }));

      expect(yielded.map(d => d.id)).not.toContain(tooOld.id);
    });

    it("counts a deployment with multiple gpuUnits=1 resources once (EXISTS, not a fanning JOIN)", async () => {
      const { repository, base } = setup();
      await createAkashBlock({ height: base });
      // Two separate groups, each with a gpuUnits=1 resource: a JOIN deployment->group->resource
      // would emit two rows for this deployment and double-count its single bid.
      const deployment = await seedGpuDeployment({ createdHeight: base, bidHeight: base, groupCount: 2, bidCount: 1 });

      const yielded = await collect(repository.findAllWithGpuResources({ minHeight: base }));

      const mine = yielded.filter(d => d.id === deployment.id);
      expect(mine).toHaveLength(1);
      expect(mine[0].relatedMessages).toHaveLength(1);
    });

    it("yields every deployment exactly once across a chunk boundary", async () => {
      const { repository, base, band } = setup();
      await createAkashBlock({ height: base });
      // Equal createdHeight forces the (createdHeight, id) tiebreaker to do the paging.
      const d1 = await seedGpuDeployment({ id: orderedId(band, 1), createdHeight: base, bidHeight: base });
      const d2 = await seedGpuDeployment({ id: orderedId(band, 2), createdHeight: base, bidHeight: base });
      const d3 = await seedGpuDeployment({ id: orderedId(band, 3), createdHeight: base, bidHeight: base });

      const yielded = await collect(repository.findAllWithGpuResources({ minHeight: base, chunkSize: 2 }));

      const mine = yielded.filter(d => [d1.id, d2.id, d3.id].includes(d.id)).map(d => d.id);
      expect(mine).toEqual([d1.id, d2.id, d3.id]);
    });

    it("rejects a non-positive chunkSize", async () => {
      const { repository, base } = setup();

      await expect(collect(repository.findAllWithGpuResources({ minHeight: base, chunkSize: 0 }))).rejects.toThrow("positive integer");
    });

    it("does not skip later deployments when a chunk contains a GPU deployment with no qualifying bid", async () => {
      const { repository, base, band } = setup();
      await createAkashBlock({ height: base });
      // D2 is a GPU deployment with no bid. With chunkSize=2 it shares the first window with D1.
      // The bid load must not shorten the chunk and end paging early — every GPU deployment is
      // still yielded once, in keyset order, with only the bid-bearing ones carrying a message.
      const d1 = await seedGpuDeployment({ id: orderedId(band, 1), createdHeight: base, bidHeight: base });
      const d2 = await seedGpuDeployment({ id: orderedId(band, 2), createdHeight: base, bidHeight: base, bidCount: 0 });
      const d3 = await seedGpuDeployment({ id: orderedId(band, 3), createdHeight: base, bidHeight: base });
      const d4 = await seedGpuDeployment({ id: orderedId(band, 4), createdHeight: base, bidHeight: base });

      const yielded = await collect(repository.findAllWithGpuResources({ minHeight: base, chunkSize: 2 }));

      const mine = yielded.filter(d => [d1.id, d2.id, d3.id, d4.id].includes(d.id));
      expect(mine.map(d => d.id)).toEqual([d1.id, d2.id, d3.id, d4.id]);
      expect(mine.map(d => d.relatedMessages.length)).toEqual([1, 0, 1, 1]);
    });
  });

  let testBand = 0;
  let blockHeightCounter = 0;

  describe("findClosureStates", () => {
    it("reports a deployment the chain has closed as closed", async () => {
      const { repository } = setup();
      const owner = createAkashAddress();
      const deployment = await createDeployment({ owner, closedHeight: 5_000_000 });

      const states = await repository.findClosureStates([{ owner, dseq: deployment.dseq }]);

      expect(states).toEqual([{ owner, dseq: deployment.dseq, isClosed: true }]);
    });

    it("reports a deployment the chain still holds open as open", async () => {
      const { repository } = setup();
      const owner = createAkashAddress();
      const deployment = await createDeployment({ owner, closedHeight: undefined });

      const states = await repository.findClosureStates([{ owner, dseq: deployment.dseq }]);

      expect(states).toEqual([{ owner, dseq: deployment.dseq, isClosed: false }]);
    });

    it("leaves out a deployment the indexer holds no row for, so absence is not read as either state", async () => {
      const { repository } = setup();

      const states = await repository.findClosureStates([{ owner: createAkashAddress(), dseq: "999999999999" }]);

      expect(states).toEqual([]);
    });

    it("matches on the owner as well as the dseq, so one owner's close cannot answer for another's", async () => {
      const { repository } = setup();
      const owner = createAkashAddress();
      const otherOwner = createAkashAddress();
      const deployment = await createDeployment({ owner, closedHeight: 5_000_000 });

      const states = await repository.findClosureStates([{ owner: otherOwner, dseq: deployment.dseq }]);

      expect(states).toEqual([]);
    });

    it("answers for each pair of a mixed batch", async () => {
      const { repository } = setup();
      const owner = createAkashAddress();
      const closed = await createDeployment({ owner, closedHeight: 5_000_000 });
      const open = await createDeployment({ owner, closedHeight: undefined });
      const unknownDseq = "888888888888";

      const states = await repository.findClosureStates([
        { owner, dseq: closed.dseq },
        { owner, dseq: open.dseq },
        { owner, dseq: unknownDseq }
      ]);

      expect(states).toHaveLength(2);
      expect(states).toContainEqual({ owner, dseq: closed.dseq, isClosed: true });
      expect(states).toContainEqual({ owner, dseq: open.dseq, isClosed: false });
    });

    it("returns nothing for an empty batch without querying", async () => {
      const { repository } = setup();

      await expect(repository.findClosureStates([])).resolves.toEqual([]);
    });
  });

  describe("findSpansWithDeployment", () => {
    it("keeps a span its owner created a deployment in, as the object it was given", async () => {
      const { repository, base, owner } = setup();
      await createDeployment({ owner, createdHeight: base + 5 });
      const span = { owner, firstHeight: base, lastHeight: base + 10, label: "kept" };

      const spans = await repository.findSpansWithDeployment([span]);

      expect(spans).toEqual([span]);
      expect(spans[0]).toBe(span);
    });

    it.each([
      { case: "one block before the span", offset: -1, isKept: false },
      { case: "at the first height of the span", offset: 0, isKept: true },
      { case: "at the last height of the span", offset: 10, isKept: true },
      { case: "one block after the span", offset: 11, isKept: false }
    ])("counts a deployment created $case: $isKept", async ({ offset, isKept }) => {
      const { repository, base, owner } = setup();
      await createDeployment({ owner, createdHeight: base + offset });

      const spans = await repository.findSpansWithDeployment([{ owner, firstHeight: base, lastHeight: base + 10 }]);

      expect(spans).toHaveLength(isKept ? 1 : 0);
    });

    it("leaves out a span in which only another owner deployed", async () => {
      const { repository, base, owner } = setup();
      await createDeployment({ owner: createAkashAddress(), createdHeight: base + 5 });

      const spans = await repository.findSpansWithDeployment([{ owner, firstHeight: base, lastHeight: base + 10 }]);

      expect(spans).toEqual([]);
    });

    it("answers each span of a batch by its own owner and heights, in the order given", async () => {
      const { repository, base, owner } = setup();
      const otherOwner = createAkashAddress();
      await Promise.all([
        createDeployment({ owner, createdHeight: base + 5 }),
        createDeployment({ owner, createdHeight: base + 6 }),
        createDeployment({ owner: otherOwner, createdHeight: base + 25 })
      ]);
      const batch = [
        { owner: otherOwner, firstHeight: base + 20, lastHeight: base + 30 },
        { owner, firstHeight: base + 20, lastHeight: base + 30 },
        { owner: otherOwner, firstHeight: base, lastHeight: base + 10 },
        { owner, firstHeight: base, lastHeight: base + 10 }
      ];

      const spans = await repository.findSpansWithDeployment(batch);

      expect(spans).toEqual([batch[0], batch[3]]);
    });

    it("returns nothing for an empty batch", async () => {
      const { repository } = setup();

      await expect(repository.findSpansWithDeployment([])).resolves.toEqual([]);
    });

    it("refuses a height that is not a whole number", async () => {
      const { repository, base, owner } = setup();

      await expect(repository.findSpansWithDeployment([{ owner, firstHeight: base, lastHeight: Number.NaN }])).rejects.toThrow("Expected a block height");
    });
  });

  describe("findLeaseStates", () => {
    it("tells a deployment with an open lease, one whose leases all closed and one never leased apart", async () => {
      const { repository, owner, base } = setup();
      const [leased, ended, neverLeased] = await Promise.all([1, 2, 3].map(() => seedOpenDeployment(owner, { createdHeight: base })));
      await seedLease(leased, { gseq: 1, closedHeight: base + 1 });
      await seedLease(leased, { gseq: 2 });
      await seedLease(ended, { closedHeight: base + 1 });

      const states = await repository.findLeaseStates([leased, ended, neverLeased].map(({ dseq }) => ({ owner, dseq })));

      expect(states).toHaveLength(3);
      expect(states).toEqual(
        expect.arrayContaining([
          { owner, dseq: leased.dseq, hasLease: true, hasOpenLease: true },
          { owner, dseq: ended.dseq, hasLease: true, hasOpenLease: false },
          { owner, dseq: neverLeased.dseq, hasLease: false, hasOpenLease: false }
        ])
      );
    });

    it("leaves out a deployment the indexer holds no row for, or that another owner holds", async () => {
      const { repository, owner, base } = setup();
      const deployment = await seedOpenDeployment(owner, { createdHeight: base });

      const states = await repository.findLeaseStates([
        { owner: createAkashAddress(), dseq: deployment.dseq },
        { owner, dseq: "999999999999" }
      ]);

      expect(states).toEqual([]);
    });

    it("returns nothing for an empty batch without querying", async () => {
      const { repository } = setup();

      await expect(repository.findLeaseStates([])).resolves.toEqual([]);
    });
  });

  describe("findStaleDeployments", () => {
    it("returns an open deployment that never had a lease", async () => {
      const { repository, owner, base } = setup();
      const deployment = await seedOpenDeployment(owner, { createdHeight: base - 1 });

      const found = await repository.findStaleDeployments({ owners: [owner], staleBeforeHeight: base });

      expect(found.map(stale => String(stale.dseq))).toEqual([deployment.dseq]);
    });

    it("returns an open deployment whose every lease closed before the cutoff", async () => {
      const { repository, owner, base } = setup();
      const deployment = await seedOpenDeployment(owner, { createdHeight: base - 1_000 });
      await seedLease(deployment, { closedHeight: base - 1 });

      const found = await repository.findStaleDeployments({ owners: [owner], staleBeforeHeight: base });

      expect(found.map(stale => String(stale.dseq))).toEqual([deployment.dseq]);
    });

    it("leaves out a deployment whose last lease closed at or after the cutoff", async () => {
      const { repository, owner, base } = setup();
      const deployment = await seedOpenDeployment(owner, { createdHeight: base - 1_000 });
      await seedLease(deployment, { gseq: 1, closedHeight: base - 500 });
      await seedLease(deployment, { gseq: 2, closedHeight: base });

      const found = await repository.findStaleDeployments({ owners: [owner], staleBeforeHeight: base });

      expect(found).toEqual([]);
    });

    it("leaves out a deployment that still holds an active lease", async () => {
      const { repository, owner, base } = setup();
      const deployment = await seedOpenDeployment(owner, { createdHeight: base - 1_000 });
      await seedLease(deployment, { gseq: 1, closedHeight: base - 500 });
      await seedLease(deployment, { gseq: 2 });

      const found = await repository.findStaleDeployments({ owners: [owner], staleBeforeHeight: base });

      expect(found).toEqual([]);
    });

    it("leaves out a deployment created at or after the cutoff", async () => {
      const { repository, owner, base } = setup();
      await seedOpenDeployment(owner, { createdHeight: base });

      const found = await repository.findStaleDeployments({ owners: [owner], staleBeforeHeight: base });

      expect(found).toEqual([]);
    });

    it("leaves out a deployment that is already closed", async () => {
      const { repository, owner, base } = setup();
      await seedOpenDeployment(owner, { createdHeight: base - 1_000, closedHeight: base - 500 });

      const found = await repository.findStaleDeployments({ owners: [owner], staleBeforeHeight: base });

      expect(found).toEqual([]);
    });

    it("leaves out the deployments of other owners", async () => {
      const { repository, owner, base } = setup();
      await seedOpenDeployment(createAkashAddress(), { createdHeight: base - 1 });

      const found = await repository.findStaleDeployments({ owners: [owner], staleBeforeHeight: base });

      expect(found).toEqual([]);
    });

    it("returns the orphans of every owner it is given, each labelled with its owner", async () => {
      const { repository, owner, base } = setup();
      const other = createAkashAddress();
      const mine = await seedOpenDeployment(owner, { createdHeight: base - 1 });
      const theirs = await seedOpenDeployment(other, { createdHeight: base - 1 });

      const found = await repository.findStaleDeployments({ owners: [owner, other], staleBeforeHeight: base });

      expect(found).toHaveLength(2);
      expect(found).toContainEqual({ owner, dseq: mine.dseq });
      expect(found).toContainEqual({ owner: other, dseq: theirs.dseq });
    });

    it("returns a deployment once however many of its leases closed before the cutoff", async () => {
      const { repository, owner, base } = setup();
      const deployment = await seedOpenDeployment(owner, { createdHeight: base - 1_000 });
      await seedLease(deployment, { gseq: 1, closedHeight: base - 500 });
      await seedLease(deployment, { gseq: 2, closedHeight: base - 400 });

      const found = await repository.findStaleDeployments({ owners: [owner], staleBeforeHeight: base });

      expect(found).toEqual([{ owner, dseq: deployment.dseq }]);
    });

    it("queries nothing when given no owners", async () => {
      const { repository, base } = setup();

      await expect(repository.findStaleDeployments({ owners: [], staleBeforeHeight: base })).resolves.toEqual([]);
    });
  });

  describe("findClosedPage", () => {
    it("returns the owner's closed deployments, newest dseq first by number rather than by text, when reversed", async () => {
      const { repository, owner } = setup();
      await seedClosedDeployments(owner, ["9", "100", "10"]);

      const { deployments } = await repository.findClosedPage({ owner, skip: 0, limit: 10, reverse: true });

      expect(deployments.map(deployment => deployment.dseq)).toEqual(["100", "10", "9"]);
    });

    it("returns the oldest dseq first when not reversed", async () => {
      const { repository, owner } = setup();
      await seedClosedDeployments(owner, ["100", "9", "10"]);

      const { deployments } = await repository.findClosedPage({ owner, skip: 0, limit: 10, reverse: false });

      expect(deployments.map(deployment => deployment.dseq)).toEqual(["9", "10", "100"]);
    });

    it("leaves out open deployments and the closed deployments of other owners", async () => {
      const { repository, owner } = setup();
      await seedClosedDeployments(owner, ["1"]);
      await createDeployment({ owner, dseq: "2", closedHeight: undefined });
      await seedClosedDeployments(createAkashAddress(), ["3"]);

      const { deployments, total } = await repository.findClosedPage({ owner, skip: 0, limit: 10, reverse: true });

      expect(deployments.map(deployment => deployment.dseq)).toEqual(["1"]);
      expect(total).toBe(1);
    });

    it("pages through the closed deployments and counts every one of them", async () => {
      const { repository, owner } = setup();
      await seedClosedDeployments(owner, ["1", "2", "3", "4"]);

      const { deployments, total } = await repository.findClosedPage({ owner, skip: 1, limit: 2, reverse: false });

      expect(deployments.map(deployment => deployment.dseq)).toEqual(["2", "3"]);
      expect(total).toBe(4);
    });

    it("still counts the closed deployments for a page past the end of them", async () => {
      const { repository, owner } = setup();
      await seedClosedDeployments(owner, ["1", "2"]);

      const { deployments, total } = await repository.findClosedPage({ owner, skip: 10, limit: 2, reverse: false });

      expect(deployments).toEqual([]);
      expect(total).toBe(2);
    });

    it("counts nothing for an owner with no closed deployment", async () => {
      const { repository, owner } = setup();

      await expect(repository.findClosedPage({ owner, skip: 0, limit: 10, reverse: false })).resolves.toEqual({ deployments: [], total: 0 });
    });

    it("returns each deployment with its groups and their resources", async () => {
      const { repository, owner } = setup();
      const [deployment] = await seedClosedDeployments(owner, ["1"]);
      const group = await createDeploymentGroup({ deploymentId: deployment.id, owner, dseq: deployment.dseq, gseq: 1 });
      await createDeploymentGroupResource({ deploymentGroupId: group.id, cpuUnits: 500, gpuVendor: "nvidia", gpuModel: "h100" });

      const { deployments } = await repository.findClosedPage({ owner, skip: 0, limit: 10, reverse: false });

      expect(deployments[0].deploymentGroups).toHaveLength(1);
      expect(deployments[0].deploymentGroups[0].deploymentGroupResources).toMatchObject([{ cpuUnits: 500, gpuVendor: "nvidia", gpuModel: "h100" }]);
    });

    it("keeps the deployments whose dseq contains the search, and counts only them", async () => {
      const { repository, owner } = setup();
      await seedClosedDeployments(owner, ["1234", "5678", "9123"]);

      const { deployments, total } = await repository.findClosedPage({
        owner,
        skip: 0,
        limit: 10,
        reverse: false,
        search: { dseqContaining: "123", dseqs: [] }
      });

      expect(deployments.map(deployment => deployment.dseq)).toEqual(["1234", "9123"]);
      expect(total).toBe(2);
    });

    it("keeps the deployments the search names by dseq alongside those whose dseq contains it", async () => {
      const { repository, owner } = setup();
      await seedClosedDeployments(owner, ["1234", "5678", "9999"]);

      const { deployments } = await repository.findClosedPage({
        owner,
        skip: 0,
        limit: 10,
        reverse: false,
        search: { dseqContaining: "123", dseqs: ["5678"] }
      });

      expect(deployments.map(deployment => deployment.dseq)).toEqual(["1234", "5678"]);
    });

    it("matches a wildcard in the search only against itself", async () => {
      const { repository, owner } = setup();
      await seedClosedDeployments(owner, ["1234"]);

      const { deployments, total } = await repository.findClosedPage({
        owner,
        skip: 0,
        limit: 10,
        reverse: false,
        search: { dseqContaining: "%", dseqs: [] }
      });

      expect(deployments).toEqual([]);
      expect(total).toBe(0);
    });

    it("counts the matches of a search for a page past the end of them", async () => {
      const { repository, owner } = setup();
      await seedClosedDeployments(owner, ["1234", "5678"]);

      const { total } = await repository.findClosedPage({
        owner,
        skip: 10,
        limit: 10,
        reverse: false,
        search: { dseqContaining: "123", dseqs: ["5678"] }
      });

      expect(total).toBe(2);
    });

    async function seedClosedDeployments(owner: string, dseqs: string[]) {
      return await Promise.all(dseqs.map(dseq => createDeployment({ owner, dseq, closedHeight: 5_000_000 })));
    }
  });

  describe("findDeploymentsWithPagination", () => {
    it("counts each deployment once, whatever its number of groups and the page asked for", async () => {
      const { repository, owner } = setup();
      const grouped = await createDeployment({ owner, createdHeight: 1, closedHeight: 5, dseq: "1" });
      await createDeployment({ owner, createdHeight: 2, closedHeight: 5, dseq: "2" });
      await createDeployment({ owner: createAkashAddress(), createdHeight: 3, closedHeight: 5, dseq: "3" });
      await createDeploymentGroup({ deploymentId: grouped.id, owner, dseq: "1", gseq: 1 });
      await createDeploymentGroup({ deploymentId: grouped.id, owner, dseq: "1", gseq: 2 });

      const { count, rows } = await repository.findDeploymentsWithPagination({ owner, limit: 1 });

      expect(count).toBe(2);
      expect(rows.map(row => row.dseq)).toEqual(["1"]);
      expect(rows[0].deploymentGroups.map(group => group.gseq).sort()).toEqual([1, 2]);
    });

    it("counts only the deployments in the state asked for", async () => {
      const { repository, owner } = setup();
      await createDeployment({ owner, createdHeight: 1, closedHeight: 5, dseq: "1" });
      await createDeployment({ owner, createdHeight: 2, closedHeight: undefined, dseq: "2" });

      const active = await repository.findDeploymentsWithPagination({ owner, state: "active" });
      const closed = await repository.findDeploymentsWithPagination({ owner, state: "closed" });

      expect(active).toMatchObject({ count: 1, rows: [{ dseq: "2" }] });
      expect(closed).toMatchObject({ count: 1, rows: [{ dseq: "1" }] });
    });

    it("leaves the count at zero when it is not asked for", async () => {
      const { repository, owner } = setup();
      await createDeployment({ owner, createdHeight: 1, dseq: "1" });

      const { count, rows } = await repository.findDeploymentsWithPagination({ owner, countTotal: false });

      expect(count).toBe(0);
      expect(rows).toHaveLength(1);
    });
  });

  describe("countActiveByOwner", () => {
    const WINDOW = { startDate: "2025-03-01", endDate: "2025-03-31" };

    it("counts a deployment that is still open inside the window", async () => {
      const { repository, owner } = setup();
      await seedDeployment({ owner, createdOn: "2025-03-05" });

      await expect(repository.countActiveByOwner(owner, WINDOW)).resolves.toBe(1);
    });

    it("counts a deployment that closed inside the window", async () => {
      const { repository, owner } = setup();
      await seedDeployment({ owner, createdOn: "2025-03-05", closedOn: "2025-03-10" });

      await expect(repository.countActiveByOwner(owner, WINDOW)).resolves.toBe(1);
    });

    it("counts a deployment that spans the whole window", async () => {
      const { repository, owner } = setup();
      await seedDeployment({ owner, createdOn: "2025-02-01", closedOn: "2025-04-10" });

      await expect(repository.countActiveByOwner(owner, WINDOW)).resolves.toBe(1);
    });

    it("counts a deployment created on the last day of the window", async () => {
      const { repository, owner } = setup();
      await seedDeployment({ owner, createdOn: "2025-03-31" });

      await expect(repository.countActiveByOwner(owner, WINDOW)).resolves.toBe(1);
    });

    it("counts a deployment closed on the first day of the window", async () => {
      const { repository, owner } = setup();
      await seedDeployment({ owner, createdOn: "2025-02-01", closedOn: "2025-03-01" });

      await expect(repository.countActiveByOwner(owner, WINDOW)).resolves.toBe(1);
    });

    it("leaves out a deployment that closed before the window", async () => {
      const { repository, owner } = setup();
      await seedDeployment({ owner, createdOn: "2025-02-01", closedOn: "2025-02-20" });

      await expect(repository.countActiveByOwner(owner, WINDOW)).resolves.toBe(0);
    });

    it("leaves out a deployment created after the window", async () => {
      const { repository, owner } = setup();
      await seedDeployment({ owner, createdOn: "2025-04-05" });

      await expect(repository.countActiveByOwner(owner, WINDOW)).resolves.toBe(0);
    });

    it("counts only the deployments of the owner asked for", async () => {
      const { repository, owner } = setup();
      await seedDeployment({ owner, createdOn: "2025-03-05" });
      await seedDeployment({ owner: createAkashAddress(), createdOn: "2025-03-05" });

      await expect(repository.countActiveByOwner(owner, WINDOW)).resolves.toBe(1);
    });

    it("counts every deployment overlapping the window, whatever its state", async () => {
      const { repository, owner } = setup();
      await seedDeployment({ owner, createdOn: "2025-03-02" });
      await seedDeployment({ owner, createdOn: "2025-03-03", closedOn: "2025-03-20" });
      await seedDeployment({ owner, createdOn: "2025-01-10", closedOn: "2025-01-20" });

      await expect(repository.countActiveByOwner(owner, WINDOW)).resolves.toBe(2);
    });

    it("counts only the deployments still open when no window is given", async () => {
      const { repository, owner } = setup();
      await seedDeployment({ owner, createdOn: "2025-03-02" });
      await seedDeployment({ owner, createdOn: "2025-03-03", closedOn: "2025-03-20" });

      await expect(repository.countActiveByOwner(owner)).resolves.toBe(1);
    });
  });

  describe("findGpuDeploymentActivity", () => {
    it("dates the latest gpu deployment by the block that created it, whether its lease is still open or not", async () => {
      const { repository, owner } = setup();
      await seedGpuLeasedDeployment({ owner, createdOn: "2025-03-05", closedOn: "2025-03-06" });
      await seedGpuLeasedDeployment({ owner, createdOn: "2025-03-10", isLeaseOpen: true });

      const activity = await repository.findGpuDeploymentActivity([owner]);

      expect(activity.latestGpuDeploymentCreatedAt).toEqual(new Date("2025-03-10T12:00:00.000Z"));
    });

    it("leaves out later deployments whose leases had no gpu and a gpu-less deployment that never got a lease", async () => {
      const { repository, owner } = setup();
      await seedGpuLeasedDeployment({ owner, createdOn: "2025-03-05", closedOn: "2025-03-06" });
      const cpuDeployment = await seedDeployment({ owner, createdOn: "2025-03-08", closedOn: "2025-03-09" });
      await seedLease(cpuDeployment, { gpuUnits: 0, closedHeight: cpuDeployment.closedHeight });
      await seedDeployment({ owner, createdOn: "2025-03-12", closedOn: "2025-03-13" });

      const activity = await repository.findGpuDeploymentActivity([owner]);

      expect(activity.latestGpuDeploymentCreatedAt).toEqual(new Date("2025-03-05T12:00:00.000Z"));
    });

    it("finds no gpu deployment for an owner who only ever ran cpu deployments", async () => {
      const { repository, owner } = setup();
      const cpuDeployment = await seedDeployment({ owner, createdOn: "2025-03-08", closedOn: "2025-03-09" });
      await seedLease(cpuDeployment, { gpuUnits: 0, closedHeight: cpuDeployment.closedHeight });

      await expect(repository.findGpuDeploymentActivity([owner])).resolves.toEqual({ latestGpuDeploymentCreatedAt: null, hasOpenDeployment: false });
    });

    it("reads every address it is given, so a deployment from an earlier address counts", async () => {
      const { repository, owner } = setup();
      const earlierAddress = createAkashAddress();
      await seedGpuLeasedDeployment({ owner, createdOn: "2025-03-05", closedOn: "2025-03-06" });
      await seedGpuLeasedDeployment({ owner: earlierAddress, createdOn: "2025-03-07" });

      await expect(repository.findGpuDeploymentActivity([owner, earlierAddress])).resolves.toEqual({
        latestGpuDeploymentCreatedAt: new Date("2025-03-07T12:00:00.000Z"),
        hasOpenDeployment: true
      });
    });

    it.each([
      { case: "a cpu deployment", gpuUnits: 0 },
      { case: "a gpu deployment", gpuUnits: 1 }
    ])("sees the owner still running when $case is open", async ({ gpuUnits }) => {
      const { repository, owner } = setup();
      await seedGpuLeasedDeployment({ owner, createdOn: "2025-03-05", closedOn: "2025-03-06" });
      const running = await seedDeployment({ owner, createdOn: "2025-03-08" });
      await seedLease(running, { gpuUnits });

      const activity = await repository.findGpuDeploymentActivity([owner]);

      expect(activity.hasOpenDeployment).toBe(true);
    });

    it("sees the owner running nothing once every deployment is closed", async () => {
      const { repository, owner } = setup();
      await seedGpuLeasedDeployment({ owner, createdOn: "2025-03-05", closedOn: "2025-03-06" });
      await seedDeployment({ owner, createdOn: "2025-03-08", closedOn: "2025-03-09" });

      const activity = await repository.findGpuDeploymentActivity([owner]);

      expect(activity.hasOpenDeployment).toBe(false);
    });

    it("leaves out the deployments of other owners", async () => {
      const { repository, owner } = setup();
      const otherOwner = createAkashAddress();
      await seedGpuLeasedDeployment({ owner, createdOn: "2025-03-05", closedOn: "2025-03-06" });
      await seedGpuLeasedDeployment({ owner: otherOwner, createdOn: "2025-03-10", isLeaseOpen: true });

      await expect(repository.findGpuDeploymentActivity([owner])).resolves.toEqual({
        latestGpuDeploymentCreatedAt: new Date("2025-03-05T12:00:00.000Z"),
        hasOpenDeployment: false
      });
    });

    it("answers no activity for no owners", async () => {
      const { repository } = setup();

      await expect(repository.findGpuDeploymentActivity([])).resolves.toEqual({ latestGpuDeploymentCreatedAt: null, hasOpenDeployment: false });
    });
  });

  describe("findGpuDeploymentOwnersSince", () => {
    it("lists every owner of a gpu deployment created since the given time, with their latest one", async () => {
      const { repository, owner } = setup();
      const otherOwner = createAkashAddress();
      await seedGpuLeasedDeployment({ owner, createdOn: "2031-03-07", closedOn: "2031-03-08" });
      await seedGpuLeasedDeployment({ owner, createdOn: "2031-03-10", isLeaseOpen: true });
      await seedGpuLeasedDeployment({ owner: otherOwner, createdOn: "2031-03-05", closedOn: "2031-03-06" });

      const owners = await repository.findGpuDeploymentOwnersSince(new Date("2031-03-05T12:00:00.000Z"));

      expect(sortByOwner(owners.filter(({ owner: found }) => [owner, otherOwner].includes(found)))).toEqual(
        sortByOwner([
          { owner, latestGpuDeploymentCreatedAt: new Date("2031-03-10T12:00:00.000Z") },
          { owner: otherOwner, latestGpuDeploymentCreatedAt: new Date("2031-03-05T12:00:00.000Z") }
        ])
      );
    });

    it("leaves out deployments created before that time and deployments that never had a gpu lease", async () => {
      const { repository, owner } = setup();
      const [earlierGpuOwner, cpuOwner, unleasedOwner] = [createAkashAddress(), createAkashAddress(), createAkashAddress()];
      await seedGpuLeasedDeployment({ owner: earlierGpuOwner, createdOn: "2032-02-20", closedOn: "2032-02-21" });
      await seedGpuLeasedDeployment({ owner, createdOn: "2032-02-25", closedOn: "2032-02-26" });
      const cpuDeployment = await seedDeployment({ owner: cpuOwner, createdOn: "2032-03-05", closedOn: "2032-03-06" });
      await seedLease(cpuDeployment, { gpuUnits: 0, closedHeight: cpuDeployment.closedHeight });
      await seedDeployment({ owner: unleasedOwner, createdOn: "2032-03-06" });
      await seedGpuLeasedDeployment({ owner, createdOn: "2032-03-08", closedOn: "2032-03-09" });

      const owners = await repository.findGpuDeploymentOwnersSince(new Date("2032-03-01T00:00:00.000Z"));

      expect(owners.filter(({ owner: found }) => [owner, earlierGpuOwner, cpuOwner, unleasedOwner].includes(found))).toEqual([
        { owner, latestGpuDeploymentCreatedAt: new Date("2032-03-08T12:00:00.000Z") }
      ]);
    });

    it("finds no owners when no block was made since that time", async () => {
      const { repository } = setup();

      await expect(repository.findGpuDeploymentOwnersSince(new Date("2040-01-01T00:00:00.000Z"))).resolves.toEqual([]);
    });

    function sortByOwner(owners: GpuDeploymentOwner[]) {
      return [...owners].sort((a, b) => a.owner.localeCompare(b.owner));
    }
  });

  async function seedGpuLeasedDeployment(input: { owner: string; createdOn: string; closedOn?: string; isLeaseOpen?: boolean }) {
    const deployment = await seedDeployment(input);
    await seedLease(deployment, { gpuUnits: 1, closedHeight: input.isLeaseOpen ? undefined : deployment.closedHeight });

    return deployment;
  }

  function setup() {
    // Resolve CHAIN_DB so the chain Sequelize instance (and its models) is initialized before the
    // static models this repository still reads through are used.
    container.resolve(CHAIN_DB);
    const repository = container.resolve(DeploymentRepository);
    testBand += 1;
    // Each test owns a disjoint, ascending height band so its query (minHeight = base) sees only
    // its own deployments: lower bands are filtered out, higher bands are seeded by later tests.
    const base = 1_000_000 + testBand * 10_000;
    return { repository, base, band: testBand, owner: createAkashAddress() };
  }

  async function collect<T>(generator: AsyncGenerator<T>) {
    const out: T[] = [];
    for await (const item of generator) out.push(item);
    return out;
  }

  // Deterministically ordered UUID: same band keeps the prefix fixed (so ids sort by seq within a
  // test), distinct bands keep ids unique across tests in the shared per-file database.
  function orderedId(band: number, seq: number) {
    return `${band.toString(16).padStart(8, "0")}-0000-4000-8000-${seq.toString(16).padStart(12, "0")}`;
  }

  async function seedDeployment(input: { owner: string; createdOn: string; closedOn?: string }) {
    const createdHeight = await seedBlockAt(input.createdOn);
    const closedHeight = input.closedOn ? await seedBlockAt(input.closedOn) : undefined;

    return await createDeployment({ owner: input.owner, createdHeight, closedHeight, dseq: faker.string.numeric(12) });
  }

  async function seedBlockAt(date: string) {
    blockHeightCounter += 1;
    const height = BLOCK_HEIGHT_BAND + blockHeightCounter;
    await createAkashBlock({ height, datetime: new Date(`${date}T12:00:00.000Z`) });

    return height;
  }

  async function seedOpenDeployment(owner: string, input: { createdHeight: number; closedHeight?: number }) {
    const deployment = await createDeployment({ owner, dseq: faker.string.numeric(12), ...input });

    return { id: deployment.id, owner: deployment.owner, dseq: deployment.dseq };
  }

  async function seedLease(deployment: { id: string; owner: string; dseq: string }, input: { gseq?: number; closedHeight?: number; gpuUnits?: number }) {
    const gseq = input.gseq ?? 1;
    const provider = await createProvider();
    const group = await createDeploymentGroup({ deploymentId: deployment.id, owner: deployment.owner, dseq: deployment.dseq, gseq });

    return await createLease({
      deploymentId: deployment.id,
      deploymentGroupId: group.id,
      owner: deployment.owner,
      dseq: deployment.dseq,
      gseq,
      oseq: 1,
      providerAddress: provider.owner,
      closedHeight: input.closedHeight,
      gpuUnits: input.gpuUnits
    });
  }

  async function seedGpuDeployment(input: {
    createdHeight: number;
    bidHeight: number;
    id?: string;
    owner?: string;
    groupCount?: number;
    gpuUnits?: number;
    bidCount?: number;
  }) {
    const owner = input.owner ?? faker.string.alphanumeric(44);
    const deployment = await createDeployment({ id: input.id, owner, createdHeight: input.createdHeight, dseq: faker.string.numeric(12) });

    for (let i = 0; i < (input.groupCount ?? 1); i++) {
      const group = await createDeploymentGroup({ deploymentId: deployment.id, owner });
      await createDeploymentGroupResource({ deploymentGroupId: group.id, gpuUnits: input.gpuUnits ?? 1 });
    }

    for (let i = 0; i < (input.bidCount ?? 1); i++) {
      const transaction = await createTransaction({ height: input.bidHeight });
      await createAkashMessage({ type: BID_TYPE, txId: transaction.id, height: input.bidHeight, relatedDeploymentId: deployment.id });
    }

    return deployment;
  }
});
