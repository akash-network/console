import { faker } from "@faker-js/faker";
import { subMinutes } from "date-fns";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { type ApiPgDatabase, POSTGRES_DB, resolveTable, TxService } from "@src/core";
import { AllowanceHoldRepository } from "./allowance-hold.repository";

describe(AllowanceHoldRepository.name, () => {
  const ttlMs = 60_000;

  it("lets the deposits of one wallet run side by side", async () => {
    const { repository, walletId } = setup();

    const holds = await Promise.all([1, 2, 3].map(() => repository.acquire({ walletId, kind: "deposit", ttlMs })));

    expect(new Set(holds.filter(Boolean)).size).toBe(3);
  });

  it("gives a wallet to one of several grants taken at once", async () => {
    const { repository, walletId } = setup();

    const holds = await Promise.all([1, 2, 3, 4].map(() => repository.acquire({ walletId, kind: "grant", ttlMs })));

    expect(holds.filter(Boolean)).toHaveLength(1);
  });

  it("keeps deposits and grants out while a grant holds the wallet, and lets them in once it is released", async () => {
    const { repository, walletId } = setup();
    const grant = await repository.acquire({ walletId, kind: "grant", ttlMs });

    expect(await repository.acquire({ walletId, kind: "deposit", ttlMs })).toBeUndefined();
    expect(await repository.acquire({ walletId, kind: "grant", ttlMs })).toBeUndefined();

    await repository.release(grant!);

    expect(await repository.acquire({ walletId, kind: "deposit", ttlMs })).toEqual(expect.any(String));
  });

  it("does not keep other wallets out", async () => {
    const { repository, walletId } = setup();
    await repository.acquire({ walletId, kind: "grant", ttlMs });

    expect(await repository.acquire({ walletId: walletId + 1, kind: "grant", ttlMs })).toEqual(expect.any(String));
  });

  it("lets others in once an unreleased grant expires", async () => {
    const { repository, walletId } = setup();
    await repository.acquire({ walletId, kind: "grant", ttlMs: -1 });

    expect(await repository.acquire({ walletId, kind: "deposit", ttlMs })).toEqual(expect.any(String));
  });

  it("moves the expiry of a grant that still holds the wallet", async () => {
    const { repository, walletId } = setup();
    const grant = await repository.acquire({ walletId, kind: "grant", ttlMs });
    const [{ expiresAt: firstExpiry }] = await findHolds(walletId);

    expect(await repository.extend({ id: grant!, walletId, ttlMs: ttlMs * 2 })).toBe(true);

    const [{ expiresAt }] = await findHolds(walletId);
    expect(expiresAt.getTime() - firstExpiry.getTime()).toBeGreaterThanOrEqual(ttlMs);
  });

  it("does not revive an expired grant, so a deposit taken since keeps the wallet", async () => {
    const { repository, walletId } = setup();
    const grant = await repository.acquire({ walletId, kind: "grant", ttlMs: -1 });
    await repository.acquire({ walletId, kind: "deposit", ttlMs });

    expect(await repository.extend({ id: grant!, walletId, ttlMs })).toBe(false);

    expect(await repository.acquire({ walletId, kind: "deposit", ttlMs })).toEqual(expect.any(String));
  });

  it("does not revive a released grant", async () => {
    const { repository, walletId } = setup();
    const grant = await repository.acquire({ walletId, kind: "grant", ttlMs });
    await repository.release(grant!);

    expect(await repository.extend({ id: grant!, walletId, ttlMs })).toBe(false);
  });

  it("extends only the hold it is given", async () => {
    const { repository, walletId } = setup();
    const deposit = await repository.acquire({ walletId, kind: "deposit", ttlMs });
    const grant = await repository.acquire({ walletId, kind: "grant", ttlMs });
    const before = (await findHolds(walletId)).find(({ id }) => id === deposit);

    await repository.extend({ id: grant!, walletId, ttlMs: ttlMs * 2 });

    expect((await findHolds(walletId)).find(({ id }) => id === deposit)).toEqual(before);
  });

  it("takes a grant over a running deposit and reports the deposit until it is released", async () => {
    const { repository, walletId } = setup();
    const deposit = await repository.acquire({ walletId, kind: "deposit", ttlMs });

    expect(await repository.acquire({ walletId, kind: "grant", ttlMs })).toEqual(expect.any(String));
    expect(await repository.hasActiveDeposit(walletId)).toBe(true);
    expect(await repository.hasActiveDeposit(walletId + 1)).toBe(false);

    await repository.release(deposit!);

    expect(await repository.hasActiveDeposit(walletId)).toBe(false);
  });

  it("counts an expired deposit as no longer running", async () => {
    const { repository, walletId } = setup();
    await repository.acquire({ walletId, kind: "deposit", ttlMs: -1 });

    expect(await repository.hasActiveDeposit(walletId)).toBe(false);
  });

  it("shows a hold to others while the transaction it was taken in is still open", async () => {
    const { repository, walletId } = setup();

    await container.resolve(TxService).transaction(async () => {
      await repository.acquire({ walletId, kind: "deposit", ttlMs });

      expect(await findHolds(walletId)).toHaveLength(1);
    });
  });

  describe("findLastSettledAt", () => {
    it("reports the latest release or expiry of the wallet's other holds", async () => {
      const { repository, walletId } = setup();
      const releasedAt = subMinutes(new Date(), 5);
      const expiredAt = subMinutes(new Date(), 3);
      await insertHold({ walletId, expiresAt: new Date(), releasedAt });
      await insertHold({ walletId, expiresAt: expiredAt });
      await insertHold({ walletId: walletId + 1, expiresAt: subMinutes(new Date(), 1) });
      const own = await repository.acquire({ walletId, kind: "grant", ttlMs });

      expect(await repository.findLastSettledAt(walletId, { except: own! })).toEqual(expiredAt);
    });

    it("reports nothing for a wallet no other hold touched", async () => {
      const { repository, walletId } = setup();
      const own = await repository.acquire({ walletId, kind: "grant", ttlMs });

      expect(await repository.findLastSettledAt(walletId, { except: own! })).toBeUndefined();
    });
  });

  it("drops the wallet's holds that settled over an hour ago and keeps the rest", async () => {
    const { repository, walletId } = setup();
    const old = subMinutes(new Date(), 61);
    const recent = subMinutes(new Date(), 59);
    await insertHold({ walletId, expiresAt: old });
    await insertHold({ walletId, expiresAt: recent });
    await insertHold({ walletId: walletId + 1, expiresAt: old });

    const taken = await repository.acquire({ walletId, kind: "deposit", ttlMs });

    expect((await findHolds(walletId)).map(({ id, expiresAt }) => (id === taken ? "taken" : expiresAt))).toEqual(expect.arrayContaining(["taken", recent]));
    expect(await findHolds(walletId)).toHaveLength(2);
    expect(await findHolds(walletId + 1)).toHaveLength(1);
  });

  async function insertHold(input: { walletId: number; expiresAt: Date; releasedAt?: Date }) {
    await container
      .resolve<ApiPgDatabase>(POSTGRES_DB)
      .insert(resolveTable("AllowanceHolds"))
      .values({ kind: "deposit", ...input });
  }

  async function findHolds(walletId: number) {
    const table = resolveTable("AllowanceHolds");

    return await container.resolve<ApiPgDatabase>(POSTGRES_DB).select().from(table).where(eq(table.walletId, walletId));
  }

  function setup() {
    return { repository: container.resolve(AllowanceHoldRepository), walletId: faker.number.int({ min: 1, max: 1_000_000_000 }) };
  }
});
