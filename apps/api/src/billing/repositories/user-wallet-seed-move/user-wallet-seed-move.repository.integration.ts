import { faker } from "@faker-js/faker";
import { eq, sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { type ApiPgDatabase, POSTGRES_DB, resolveTable } from "@src/core";
import { type UserWalletSeedMoveInput, type UserWalletSeedMoveOutput, UserWalletSeedMoveRepository } from "./user-wallet-seed-move.repository";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

describe(UserWalletSeedMoveRepository.name, () => {
  describe("createUnlessStarted", () => {
    it("saves a move with the read it was started from", async () => {
      const { repository, moveInput } = setup();
      const input = moveInput({ readLimit: 5_000_000, readHeight: 1234, feeLimit: 700_000, feeExpiresAt: new Date("2030-01-01T00:00:00.000Z") });

      const move = await repository.createUnlessStarted(input);

      expect(move).toMatchObject({ ...input, id: expect.any(String), revokeSentAt: null, revokeTxHash: null, failure: null, claimedUntil: null });
    });

    it("returns the move a user wallet already has for the address it leaves, with the read it saved first", async () => {
      const { repository, moveInput } = setup();
      const first = await repository.createUnlessStarted(moveInput({ readLimit: 5_000_000 }));

      const second = await repository.createUnlessStarted(moveInput({ readLimit: 1, toAddress: createAkashAddress() }));

      expect(second).toEqual(first);
    });

    it("saves another move for the same user wallet once it leaves another address", async () => {
      const { repository, moveInput } = setup();
      const first = await repository.createUnlessStarted(moveInput({ status: "completed" }));

      const second = await repository.createUnlessStarted(moveInput({ fromAddress: first.toAddress, toAddress: createAkashAddress() }));

      expect(second.id).not.toBe(first.id);
      expect(second.fromAddress).toBe(first.toAddress);
    });

    it("keeps a larger balance than a 32-bit number holds", async () => {
      const { repository, moveInput } = setup();

      const move = await repository.createUnlessStarted(moveInput({ readLimit: 9_000_000_000_000, readHeight: 3_000_000_000 }));

      expect(move).toMatchObject({ readLimit: 9_000_000_000_000, readHeight: 3_000_000_000 });
    });
  });

  describe("findAddressesLeftBy", () => {
    it("lists every address the user wallet moved away from, newest first", async () => {
      const { repository, moveInput, backdate } = setup();
      const userWalletId = faker.number.int({ min: 1_000_000, max: 2_000_000_000 });
      const first = await repository.createUnlessStarted(moveInput({ userWalletId, status: "completed" }));
      await backdate(first);
      const second = await repository.createUnlessStarted(
        moveInput({ userWalletId, fromAddress: first.toAddress, toAddress: createAkashAddress(), status: "completed" })
      );

      await expect(repository.findAddressesLeftBy({ id: userWalletId, address: second.toAddress })).resolves.toEqual([first.toAddress, first.fromAddress]);
    });

    it("leaves out the address the user wallet still has while its move has not changed it", async () => {
      const { repository, moveInput } = setup();
      const userWalletId = faker.number.int({ min: 1_000_000, max: 2_000_000_000 });
      const move = await repository.createUnlessStarted(moveInput({ userWalletId, status: "revoking" }));

      await expect(repository.findAddressesLeftBy({ id: userWalletId, address: move.fromAddress })).resolves.toEqual([]);
    });

    it("lists an address once when the user wallet left it on more than one network", async () => {
      const { repository, moveInput } = setup();
      const userWalletId = faker.number.int({ min: 1_000_000, max: 2_000_000_000 });
      const move = await repository.createUnlessStarted(moveInput({ userWalletId, status: "completed" }));
      await repository.createUnlessStarted(moveInput({ userWalletId, network: "other", toAddress: move.toAddress, status: "completed" }));

      await expect(repository.findAddressesLeftBy({ id: userWalletId, address: move.toAddress })).resolves.toEqual([move.fromAddress]);
    });

    it("lists nothing for a user wallet that never moved", async () => {
      const { repository, moveInput } = setup();
      const userWalletId = faker.number.int({ min: 1_000_000, max: 2_000_000_000 });
      const move = await repository.createUnlessStarted(moveInput({ userWalletId, status: "completed" }));

      await expect(repository.findAddressesLeftBy({ id: userWalletId + 1, address: move.toAddress })).resolves.toEqual([]);
    });
  });

  describe("findUnsettledOf", () => {
    it.each(["revoking", "revoked", "crediting", "failed"] as const)("finds a %s move of that user wallet on that network only", async status => {
      const { repository, moveInput } = setup();
      const move = await repository.createUnlessStarted(moveInput({ status }));

      await expect(repository.findUnsettledOf(move.userWalletId, move.network)).resolves.toEqual(move);
      await expect(repository.findUnsettledOf(move.userWalletId + 1, move.network)).resolves.toBeUndefined();
      await expect(repository.findUnsettledOf(move.userWalletId, "other")).resolves.toBeUndefined();
    });

    it("finds nothing for a user wallet whose moves are all completed", async () => {
      const { repository, moveInput } = setup();
      const move = await repository.createUnlessStarted(moveInput({ status: "completed" }));

      await expect(repository.findUnsettledOf(move.userWalletId, move.network)).resolves.toBeUndefined();
    });

    it("finds the newest of several moves that are not completed", async () => {
      const { repository, moveInput, backdate } = setup();
      const older = await repository.createUnlessStarted(moveInput({ status: "failed" }));
      await backdate(older);
      const newer = await repository.createUnlessStarted(moveInput({ fromAddress: older.toAddress, toAddress: createAkashAddress(), status: "revoking" }));

      await expect(repository.findUnsettledOf(newer.userWalletId, newer.network)).resolves.toEqual(newer);
    });
  });

  describe("updateFrom", () => {
    it("changes the given fields of one move that is in the expected state and returns it", async () => {
      const { repository, moveInput, findMove } = setup();
      const move = await repository.createUnlessStarted(moveInput());
      const untouched = await repository.createUnlessStarted(moveInput({ userWalletId: move.userWalletId + 1 }));
      const revokeSentAt = new Date("2026-12-06T12:00:00.000Z");

      const updated = await repository.updateFrom(move.id, "revoking", { status: "revoked", revokeTxHash: "AB".repeat(32), revokeSentAt });

      expect(updated).toMatchObject({ id: move.id, status: "revoked", revokeTxHash: "AB".repeat(32), revokeSentAt, readLimit: move.readLimit });
      await expect(findMove(untouched)).resolves.toEqual(untouched);
    });

    it("changes nothing and returns nothing when the move has left the expected state", async () => {
      const { repository, moveInput, findMove } = setup();
      const move = await repository.createUnlessStarted(moveInput({ status: "completed" }));

      await expect(repository.updateFrom(move.id, "crediting", { status: "revoked" })).resolves.toBeUndefined();

      await expect(findMove(move)).resolves.toEqual(move);
    });

    it("lets only one of two runs take the same step", async () => {
      const { repository, moveInput } = setup();
      const move = await repository.createUnlessStarted(moveInput({ status: "revoked" }));

      const steps = await Promise.all([1, 2, 3, 4].map(() => repository.updateFrom(move.id, "revoked", { status: "crediting" })));

      expect(steps.filter(Boolean)).toHaveLength(1);
    });
  });

  describe("claim", () => {
    it("gives a free move to the run that asks, with its current state", async () => {
      const { repository, moveInput } = setup();
      const move = await repository.createUnlessStarted(moveInput({ status: "revoked" }));

      const claimed = await repository.claim(move.id, 600);

      expect(claimed).toMatchObject({ id: move.id, status: "revoked" });
      expect(claimed!.claimedUntil.getTime() - Date.now()).toBeGreaterThan(540_000);
      expect(claimed!.claimedUntil.getTime() - Date.now()).toBeLessThan(660_000);
    });

    it("refuses a move another run holds, and leaves that claim as it is", async () => {
      const { repository, moveInput, findMove } = setup();
      const move = await repository.createUnlessStarted(moveInput());
      const held = await repository.claim(move.id, 600);

      await expect(repository.claim(move.id, 6000)).resolves.toBeUndefined();

      await expect(findMove(move)).resolves.toMatchObject({ claimedUntil: held!.claimedUntil });
    });

    it("gives a move to one of several runs asking at once", async () => {
      const { repository, moveInput } = setup();
      const move = await repository.createUnlessStarted(moveInput());

      const claims = await Promise.all([1, 2, 3, 4].map(() => repository.claim(move.id, 600)));

      expect(claims.filter(Boolean)).toHaveLength(1);
    });

    it("gives a move whose claim has lapsed to the next run", async () => {
      const { repository, moveInput } = setup();
      const move = await repository.createUnlessStarted(moveInput());
      await repository.claim(move.id, -1);

      await expect(repository.claim(move.id, 600)).resolves.toMatchObject({ id: move.id });
    });

    it("claims only the move it is asked for", async () => {
      const { repository, moveInput, findMove } = setup();
      const move = await repository.createUnlessStarted(moveInput());
      const other = await repository.createUnlessStarted(moveInput({ userWalletId: move.userWalletId + 1 }));

      await repository.claim(move.id, 600);

      await expect(findMove(other)).resolves.toMatchObject({ claimedUntil: null });
    });
  });

  describe("release", () => {
    it("frees a held move for the next run and leaves other claims alone", async () => {
      const { repository, moveInput, findMove } = setup();
      const move = await repository.createUnlessStarted(moveInput());
      const other = await repository.createUnlessStarted(moveInput({ userWalletId: move.userWalletId + 1 }));
      const held = await repository.claim(move.id, 600);
      const otherHeld = await repository.claim(other.id, 900);

      await repository.release(move.id, held!.claimedUntil);

      await expect(findMove(move)).resolves.toMatchObject({ claimedUntil: null });
      await expect(findMove(other)).resolves.toMatchObject({ claimedUntil: otherHeld!.claimedUntil });
    });

    it("leaves the claim another run took after this one lapsed", async () => {
      const { repository, moveInput, findMove } = setup();
      const move = await repository.createUnlessStarted(moveInput());
      const lapsed = await repository.claim(move.id, -1);
      const taken = await repository.claim(move.id, 600);

      await repository.release(move.id, lapsed!.claimedUntil);

      await expect(findMove(move)).resolves.toMatchObject({ claimedUntil: taken!.claimedUntil });
    });
  });

  function setup() {
    const network = `net-${faker.string.alphanumeric(12)}`;
    const userWalletId = faker.number.int({ min: 1, max: 900 });
    const fromAddress = createAkashAddress();
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const table = resolveTable("UserWalletSeedMoves");
    const moveInput = (overrides: Partial<UserWalletSeedMoveInput> = {}): UserWalletSeedMoveInput => ({
      userWalletId,
      network,
      granterAddress: createAkashAddress(),
      fromAddress,
      fromSeedVersion: "v2",
      toAddress: createAkashAddress(),
      toSeedVersion: "v3",
      status: "revoking",
      readLimit: 1_000_000,
      readHeight: 100,
      feeLimit: 0,
      feeExpiresAt: null,
      ...overrides
    });
    const findMove = async ({ id }: Pick<UserWalletSeedMoveOutput, "id">) => (await db.select().from(table).where(eq(table.id, id)))[0];
    const backdate = async ({ id }: Pick<UserWalletSeedMoveOutput, "id">) => {
      await db
        .update(table)
        .set({ createdAt: sql`now() - interval '1 hour'` })
        .where(eq(table.id, id));
    };

    return { repository: container.resolve(UserWalletSeedMoveRepository), moveInput, findMove, backdate };
  }
});
