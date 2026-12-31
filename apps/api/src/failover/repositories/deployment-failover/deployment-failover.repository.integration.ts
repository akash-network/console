import { subHours, subMinutes } from "date-fns";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { DeploymentFailoverRepository } from "./deployment-failover.repository";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedDeploymentFailover } from "@test/seeders/db/deployment-failover.seeder";
import { createDseq } from "@test/seeders/db/deployment-setting.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";

const FROM = { fromOseq: 1, fromPrice: { denom: "uact", amount: "10" } };

describe(DeploymentFailoverRepository.name, () => {
  it("starts one move per placement however many sweeps see the same loss", async () => {
    const { repository, newFailover } = await setup();

    const started = await Promise.all(Array.from({ length: 4 }, () => repository.start(newFailover)));

    expect(started.filter(Boolean)).toHaveLength(1);
    expect(started.find(Boolean)).toMatchObject({ status: "moving", excludedProviders: [], finishedAt: null });
  });

  it("starts another placement of the same deployment alongside", async () => {
    const { repository, newFailover } = await setup();
    await repository.start(newFailover);

    expect(await repository.start({ ...newFailover, gseq: 2 })).toBeDefined();
  });

  it("starts a placement again once its earlier move is over", async () => {
    const { repository, newFailover } = await setup();
    const first = await repository.start(newFailover);
    await repository.finish(first!.id, { status: "moved" });

    expect(await repository.start(newFailover)).toMatchObject({ status: "moving" });
  });

  it("finishes a move once and changes it no further", async () => {
    const { repository, newFailover } = await setup();
    const { id } = (await repository.start(newFailover))!;

    expect(await repository.saveProgress(id, { toProvider: "akash1new", excludedProviders: ["akash1old"] })).toMatchObject({
      toProvider: "akash1new",
      excludedProviders: ["akash1old"]
    });
    expect(await repository.finish(id, { status: "cancelled", outcome: "provider_back" })).toMatchObject({
      status: "cancelled",
      outcome: "provider_back",
      finishedAt: expect.any(Date)
    });
    expect(await repository.finish(id, { status: "moved" })).toBeUndefined();
    await expect(repository.saveProgress(id, { toProvider: "akash1later" })).rejects.toThrow("already finished");
    expect(await repository.findMoving(id)).toBeUndefined();
  });

  it("finds moves under way and none that are over", async () => {
    const { repository, seed } = await setup();
    const moving = await seed({ status: "moving" });
    const over = await seed({ status: "moved", finishedAt: new Date() });

    const ids = (await repository.findAllMoving()).map(({ id }) => id);

    expect(await repository.findMoving(moving.id)).toMatchObject({ id: moving.id });
    expect(ids).toContain(moving.id);
    expect(ids).not.toContain(over.id);
  });

  it("finds the newest move of each placement of exactly the deployments asked for", async () => {
    const { repository, seed, owner } = await setup();
    const [dseq, otherDseq] = [createDseq(), createDseq()];
    await seed({ dseq, status: "moved", createdAt: subHours(new Date(), 2) });
    await seed({ dseq, status: "failed", outcome: "no_provider", fromProvider: "akash1first", fromOseq: 3, createdAt: subHours(new Date(), 1) });
    await seed({ dseq, gseq: 2, status: "cancelled", outcome: "turned_off", fromProvider: "akash1second" });
    await seed({ dseq: otherDseq });
    await seed({ dseq, owner: createAkashAddress() });

    expect(await repository.findLatestOf([{ owner, dseq }])).toEqual([
      { owner, dseq, gseq: 1, reason: "lease_lost", status: "failed", outcome: "no_provider", fromProvider: "akash1first", fromOseq: 3 },
      { owner, dseq, gseq: 2, reason: "lease_lost", status: "cancelled", outcome: "turned_off", fromProvider: "akash1second", fromOseq: 1 }
    ]);
    expect(await repository.findLatestOf([])).toEqual([]);
  });

  it("finds every move of the same placement, newest first, and stores what became of its domains", async () => {
    const { repository, seed } = await setup();
    const dseq = createDseq();
    const older = await seed({ dseq, status: "moved", createdAt: subHours(new Date(), 2) });
    const newer = await seed({ dseq, status: "moved", createdAt: subHours(new Date(), 1) });
    await seed({ dseq, gseq: 2 });
    await seed({ dseq, owner: createAkashAddress() });
    const change = { domain: "app.example.com", service: "web", toHost: "x.new.net", state: "updated" as const };

    await repository.saveDnsChanges(older.id, [change]);

    const history = await repository.findPlacementHistoryOf(older.id);
    expect(history.map(({ id, dnsChanges }) => ({ id, dnsChanges }))).toEqual([
      { id: newer.id, dnsChanges: null },
      { id: older.id, dnsChanges: [change] }
    ]);
  });

  it("settles a move's domains once, so a second run has nothing left to tell", async () => {
    const { repository, seed } = await setup();
    const pending = { domain: "app.example.com", service: "web", toHost: null, state: "pending" as const };
    const settled = { ...pending, state: "updated" as const };
    const waiting = await seed({ status: "moved", dnsChanges: [pending] });
    const untouched = await seed({ status: "moved", dnsChanges: null });

    expect(await repository.settleDnsChanges(waiting.id, [settled])).toBe(true);
    expect(await repository.settleDnsChanges(waiting.id, [{ ...settled, state: "manual" }])).toBe(false);
    expect(await repository.settleDnsChanges(untouched.id, [])).toBe(true);
    expect(await repository.settleDnsChanges(untouched.id, [])).toBe(false);

    const [found] = await repository.findPlacementHistoryOf(waiting.id);
    expect(found.dnsChanges).toEqual([settled]);
  });

  it("lists the newest moves of all the deployment's placements up to the limit", async () => {
    const { repository, seed, owner } = await setup();
    const dseq = createDseq();
    await seed({ dseq, createdAt: subHours(new Date(), 3), status: "moved" });
    const second = await seed({ dseq, createdAt: subHours(new Date(), 2), gseq: 2 });
    const newest = await seed({ dseq, createdAt: subHours(new Date(), 1) });
    await seed({ dseq, owner: createAkashAddress() });

    expect((await repository.findHistoryOf({ owner, dseq }, 2)).map(({ id }) => id)).toEqual([newest.id, second.id]);
  });

  it("finds the recent moves whose domains still have to be settled", async () => {
    const { repository, seed, owner } = await setup();
    const pending = { domain: "example.com", service: "web", toHost: null, state: "pending" } as const;
    const settled = { ...pending, domain: "done.example.com", state: "manual" } as const;
    const landed = { status: "moved", finishedAt: subHours(new Date(), 1) } as const;
    const untouched = await seed(landed);
    const waiting = await seed({ ...landed, dnsChanges: [settled, pending] });
    await seed({ ...landed, dnsChanges: [settled] });
    await seed({ ...landed, dnsChanges: [] });
    await seed({ ...landed, finishedAt: subHours(new Date(), 25) });
    await seed({ status: "failed", finishedAt: subHours(new Date(), 1) });

    const found = await repository.findMovedWithPendingDns(subHours(new Date(), 24));

    const idsOfOwner = found.filter(move => move.owner === owner).map(({ id }) => id);
    expect(idsOfOwner.sort()).toEqual([untouched.id, waiting.id].sort());
  });

  it("says what each move of the placement started from, oldest first", async () => {
    const { repository, seed, owner } = await setup();
    const dseq = createDseq();
    const newer = await seed({ dseq, status: "moved", createdAt: subHours(new Date(), 1) });
    const older = await seed({ dseq, status: "moved", createdAt: subHours(new Date(), 2), fromPrice: { denom: "uact", amount: "8" } });
    await seed({ dseq, gseq: 2 });
    await seed({ dseq, owner: createAkashAddress() });

    expect(await repository.findEarlierMovesOf({ owner, dseq, gseq: 1 })).toEqual(
      [older, newer].map(({ fromProvider, fromPrice, excludedProviders, createdAt, finishedAt }) => ({
        fromProvider,
        fromPrice,
        excludedProviders,
        createdAt,
        finishedAt
      }))
    );
  });

  it("counts only the deployment's own moves that landed since the given time", async () => {
    const { repository, seed, owner } = await setup();
    const dseq = createDseq();
    const recently = subMinutes(new Date(), 5);
    await seed({ dseq, status: "moved", finishedAt: recently });
    await seed({ dseq, gseq: 2, status: "moved", finishedAt: recently });
    await seed({ dseq, status: "failed", finishedAt: recently });
    await seed({ dseq, status: "moved", finishedAt: subHours(new Date(), 25) });
    await seed({ dseq: createDseq(), status: "moved", finishedAt: recently });
    await seed({ dseq, owner: createAkashAddress(), status: "moved", finishedAt: recently });

    expect(await repository.countMovedSince({ owner, dseq }, subHours(new Date(), 24))).toBe(2);
  });

  async function setup() {
    const { wallet, user, address: owner } = await seedUserWithWallet();
    const tenant = { walletId: wallet.id, organizationId: wallet.organizationId!, owner };

    return {
      repository: container.resolve(DeploymentFailoverRepository),
      owner,
      newFailover: { ...tenant, ...FROM, userId: user.id, dseq: createDseq(), gseq: 1, reason: "lease_lost" as const, fromProvider: createAkashAddress() },
      seed: async (overrides: Partial<Parameters<typeof seedDeploymentFailover>[0]>) => await seedDeploymentFailover({ ...tenant, ...overrides })
    };
  }
});
