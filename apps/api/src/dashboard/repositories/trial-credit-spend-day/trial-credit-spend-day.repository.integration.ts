import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { TrialCreditSpendDayRepository } from "./trial-credit-spend-day.repository";

describe(TrialCreditSpendDayRepository.name, () => {
  describe("upsert", () => {
    it("stores a day's figure", async () => {
      const { repository, network } = setup();

      await repository.upsert({ network, date: "2026-12-02", uusdSpent: 1_250_000.5 });

      expect(await repository.findAllOf(network)).toEqual([{ date: "2026-12-02", uusdSpent: 1_250_000.5 }]);
    });

    it("replaces the figure of a day that is stored again", async () => {
      const { repository, network } = setup();
      await repository.upsert({ network, date: "2026-12-02", uusdSpent: 10 });

      await repository.upsert({ network, date: "2026-12-02", uusdSpent: 25 });

      expect(await repository.findAllOf(network)).toEqual([{ date: "2026-12-02", uusdSpent: 25 }]);
    });

    it("marks a replaced figure as changed", async () => {
      const { repository, network } = setup();
      await repository.upsert({ network, date: "2026-12-02", uusdSpent: 10 });
      const [stored] = await repository.find({ network });
      const lastChangedAt = faker.date.past();
      await repository.updateById(stored.id, { updatedAt: lastChangedAt });

      await repository.upsert({ network, date: "2026-12-02", uusdSpent: 25 });

      const [replaced] = await repository.find({ network });
      expect(replaced.updatedAt.getTime()).toBeGreaterThan(lastChangedAt.getTime());
    });

    it("keeps the same day of another network apart", async () => {
      const { repository, network } = setup();
      const otherNetwork = aNetwork();
      await repository.upsert({ network, date: "2026-12-02", uusdSpent: 10 });

      await repository.upsert({ network: otherNetwork, date: "2026-12-02", uusdSpent: 99 });

      expect(await repository.findAllOf(network)).toEqual([{ date: "2026-12-02", uusdSpent: 10 }]);
      expect(await repository.findAllOf(otherNetwork)).toEqual([{ date: "2026-12-02", uusdSpent: 99 }]);
    });
  });

  describe("findLatestDate", () => {
    it("returns the most recent stored day of the network", async () => {
      const { repository, network } = setup();
      await repository.upsert({ network, date: "2026-12-02", uusdSpent: 1 });
      await repository.upsert({ network, date: "2026-12-03", uusdSpent: 1 });
      await repository.upsert({ network, date: "2026-11-30", uusdSpent: 1 });
      await repository.upsert({ network: aNetwork(), date: "2026-12-09", uusdSpent: 1 });

      expect(await repository.findLatestDate(network)).toBe("2026-12-03");
    });

    it("returns nothing for a network with no stored day", async () => {
      const { repository, network } = setup();

      expect(await repository.findLatestDate(network)).toBeUndefined();
    });
  });

  describe("findAllOf", () => {
    it("returns the network's days oldest first", async () => {
      const { repository, network } = setup();
      await repository.upsert({ network, date: "2026-12-03", uusdSpent: 3 });
      await repository.upsert({ network, date: "2026-12-01", uusdSpent: 1 });
      await repository.upsert({ network, date: "2026-12-02", uusdSpent: 2 });

      expect((await repository.findAllOf(network)).map(day => day.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    });
  });

  function setup() {
    return { repository: container.resolve(TrialCreditSpendDayRepository), network: aNetwork() };
  }
});

function aNetwork() {
  return `net-${faker.string.alphanumeric(10)}`;
}
