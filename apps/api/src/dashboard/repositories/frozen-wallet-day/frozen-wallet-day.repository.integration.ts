import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { FrozenWalletDayRepository, type FrozenWalletsOfDay } from "./frozen-wallet-day.repository";

describe(FrozenWalletDayRepository.name, () => {
  describe("upsert", () => {
    it("stores a day's figures", async () => {
      const { repository, network } = setup();

      await repository.upsert(
        aDay({ network, date: "2026-12-09", walletCount: 5750, ownerFrozenWalletCount: 1, liquidUakt: 1, stakedUakt: 2, unbondingUakt: 3, heldUakt: 4 })
      );

      expect(await repository.findAllOf(network)).toEqual([
        {
          date: "2026-12-09",
          walletCount: 5750,
          ownerFrozenWalletCount: 1,
          liquidUakt: 1,
          stakedUakt: 2,
          unbondingUakt: 3,
          heldUakt: 4,
          updatedAt: expect.any(Date)
        }
      ]);
    });

    it("keeps amounts larger than a 32-bit integer", async () => {
      const { repository, network } = setup();

      await repository.upsert(aDay({ network, unbondingUakt: 2_900_000_000_000, heldUakt: 343_559_069_305 }));

      expect(await repository.findAllOf(network)).toEqual([expect.objectContaining({ unbondingUakt: 2_900_000_000_000, heldUakt: 343_559_069_305 })]);
    });

    it("replaces every figure of a day that is stored again", async () => {
      const { repository, network } = setup();
      await repository.upsert(
        aDay({ network, date: "2026-12-09", walletCount: 1, ownerFrozenWalletCount: 1, liquidUakt: 1, stakedUakt: 1, unbondingUakt: 1, heldUakt: 1 })
      );

      await repository.upsert(
        aDay({ network, date: "2026-12-09", walletCount: 9, ownerFrozenWalletCount: 4, liquidUakt: 8, stakedUakt: 7, unbondingUakt: 6, heldUakt: 5 })
      );

      expect(await repository.findAllOf(network)).toEqual([
        {
          date: "2026-12-09",
          walletCount: 9,
          ownerFrozenWalletCount: 4,
          liquidUakt: 8,
          stakedUakt: 7,
          unbondingUakt: 6,
          heldUakt: 5,
          updatedAt: expect.any(Date)
        }
      ]);
    });

    it("marks replaced figures as changed", async () => {
      const { repository, network } = setup();
      await repository.upsert(aDay({ network, date: "2026-12-09" }));
      const [stored] = await repository.find({ network });
      const lastChangedAt = faker.date.past();
      await repository.updateById(stored.id, { updatedAt: lastChangedAt });

      await repository.upsert(aDay({ network, date: "2026-12-09" }));

      const [replaced] = await repository.findAllOf(network);
      expect(replaced.updatedAt.getTime()).toBeGreaterThan(lastChangedAt.getTime());
    });

    it("keeps the same day of another network apart", async () => {
      const { repository, network } = setup();
      const otherNetwork = aNetwork();
      await repository.upsert(aDay({ network, date: "2026-12-09", walletCount: 10 }));

      await repository.upsert(aDay({ network: otherNetwork, date: "2026-12-09", walletCount: 99 }));

      expect(await repository.findAllOf(network)).toEqual([expect.objectContaining({ walletCount: 10 })]);
      expect(await repository.findAllOf(otherNetwork)).toEqual([expect.objectContaining({ walletCount: 99 })]);
    });
  });

  describe("findAllOf", () => {
    it("returns the network's days oldest first", async () => {
      const { repository, network } = setup();
      await repository.upsert(aDay({ network, date: "2026-12-11" }));
      await repository.upsert(aDay({ network, date: "2026-12-09" }));
      await repository.upsert(aDay({ network, date: "2026-12-10" }));

      expect((await repository.findAllOf(network)).map(day => day.date)).toEqual(["2026-12-09", "2026-12-10", "2026-12-11"]);
    });

    it("returns nothing for a network with no stored day", async () => {
      const { repository, network } = setup();

      expect(await repository.findAllOf(network)).toEqual([]);
    });
  });

  function setup() {
    return { repository: container.resolve(FrozenWalletDayRepository), network: aNetwork() };
  }
});

function aDay(overrides: Partial<FrozenWalletsOfDay> & Pick<FrozenWalletsOfDay, "network">): FrozenWalletsOfDay {
  return { date: "2026-12-09", walletCount: 0, ownerFrozenWalletCount: 0, liquidUakt: 0, stakedUakt: 0, unbondingUakt: 0, heldUakt: 0, ...overrides };
}

function aNetwork() {
  return `net-${faker.string.alphanumeric(10)}`;
}
