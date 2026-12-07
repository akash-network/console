import { Day } from "@akashnetwork/database/dbSchemas/base";
import { faker } from "@faker-js/faker";
import { beforeAll, describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import { DayRepository } from "./day.repository";

import { createAkashBlock } from "@test/seeders";

describe(DayRepository.name, () => {
  beforeAll(async () => {
    await container.resolve(CHAIN_DB).authenticate();
  });

  describe("findCompletedDaysAfter", () => {
    it("returns the completed days after the given date, oldest first", async () => {
      const { repository } = setup();
      const third = await seedDay({ date: "2031-01-03", aktPrice: 0.7 });
      await seedDay({ date: "2031-01-01" });
      const second = await seedDay({ date: "2031-01-02", aktPrice: 0.5 });

      const days = await repository.findCompletedDaysAfter(new Date("2031-01-01T00:00:00.000Z"), 2);

      expect(days).toEqual([
        { date: new Date("2031-01-02T00:00:00.000Z"), firstBlockHeight: second.firstBlockHeight, lastBlockHeight: second.lastBlockHeight, aktPrice: 0.5 },
        { date: new Date("2031-01-03T00:00:00.000Z"), firstBlockHeight: third.firstBlockHeight, lastBlockHeight: third.lastBlockHeight, aktPrice: 0.7 }
      ]);
    });

    it("returns no more days than the limit", async () => {
      const { repository } = setup();
      await seedDay({ date: "2032-01-02" });
      await seedDay({ date: "2032-01-03" });
      await seedDay({ date: "2032-01-04" });

      const days = await repository.findCompletedDaysAfter(new Date("2032-01-01T00:00:00.000Z"), 2);

      expect(days.map(day => day.date.toISOString().slice(0, 10))).toEqual(["2032-01-02", "2032-01-03"]);
    });

    it("skips a day the chain has not moved on from", async () => {
      const { repository } = setup();
      await seedDay({ date: "2033-01-02", isCompleted: false });
      await seedDay({ date: "2033-01-03" });

      const days = await repository.findCompletedDaysAfter(new Date("2033-01-01T00:00:00.000Z"), 1);

      expect(days.map(day => day.date.toISOString().slice(0, 10))).toEqual(["2033-01-03"]);
    });

    it("skips a day whose last block the indexer has not processed yet", async () => {
      const { repository } = setup();
      await seedDay({ date: "2034-01-02", isLastBlockProcessed: false });
      await seedDay({ date: "2034-01-03" });

      const days = await repository.findCompletedDaysAfter(new Date("2034-01-01T00:00:00.000Z"), 1);

      expect(days.map(day => day.date.toISOString().slice(0, 10))).toEqual(["2034-01-03"]);
    });

    it("reports a day without an AKT price as having none", async () => {
      const { repository } = setup();
      await seedDay({ date: "2035-01-02", aktPrice: null });

      const [day] = await repository.findCompletedDaysAfter(new Date("2035-01-01T00:00:00.000Z"), 1);

      expect(day.aktPrice).toBeNull();
    });
  });

  describe("findCompletedDaysBetween", () => {
    it("returns the completed days from the first to the last date, both included, oldest first", async () => {
      const { repository } = setup();
      await seedDay({ date: "2041-01-01" });
      const last = await seedDay({ date: "2041-01-04", aktPrice: 0.7 });
      const first = await seedDay({ date: "2041-01-02", aktPrice: 0.5 });
      await seedDay({ date: "2041-01-03", isCompleted: false });
      await seedDay({ date: "2041-01-05" });

      const days = await repository.findCompletedDaysBetween(new Date("2041-01-02T00:00:00.000Z"), new Date("2041-01-04T00:00:00.000Z"));

      expect(days).toEqual([
        { date: new Date("2041-01-02T00:00:00.000Z"), firstBlockHeight: first.firstBlockHeight, lastBlockHeight: first.lastBlockHeight, aktPrice: 0.5 },
        { date: new Date("2041-01-04T00:00:00.000Z"), firstBlockHeight: last.firstBlockHeight, lastBlockHeight: last.lastBlockHeight, aktPrice: 0.7 }
      ]);
    });

    it("returns every completed day from the first date on when no last date is given", async () => {
      const { repository } = setup();
      await seedDay({ date: "2095-01-01" });
      await seedDay({ date: "2095-01-02" });
      await seedDay({ date: "2095-01-03" });
      await seedDay({ date: "2095-01-04", isLastBlockProcessed: false });

      const days = await repository.findCompletedDaysBetween(new Date("2095-01-02T00:00:00.000Z"));

      expect(days.slice(0, 2).map(day => day.date.toISOString().slice(0, 10))).toEqual(["2095-01-02", "2095-01-03"]);
      expect(days.map(day => day.date.toISOString().slice(0, 10))).not.toContain("2095-01-04");
    });
  });

  describe("findLatestCompletedDay", () => {
    it("returns the most recent completed day, not the one in progress", async () => {
      const { repository } = setup();
      await seedDay({ date: "2099-01-01" });
      const latest = await seedDay({ date: "2099-01-02", aktPrice: 1.5 });
      await seedDay({ date: "2099-01-03", isCompleted: false });
      await seedDay({ date: "2099-01-04", isLastBlockProcessed: false });

      const day = await repository.findLatestCompletedDay();

      expect(day).toEqual({
        date: new Date("2099-01-02T00:00:00.000Z"),
        firstBlockHeight: latest.firstBlockHeight,
        lastBlockHeight: latest.lastBlockHeight,
        aktPrice: 1.5
      });
    });
  });

  function setup() {
    return { repository: container.resolve(DayRepository) };
  }
});

async function seedDay(input: { date: string; aktPrice?: number | null; isCompleted?: boolean; isLastBlockProcessed?: boolean }) {
  const id = faker.string.uuid();
  const firstBlockHeight = faker.number.int({ min: 100_000_000, max: 2_000_000_000 });
  const lastBlockHeight = firstBlockHeight + 100;
  const isCompleted = input.isCompleted ?? true;

  await createAkashBlock({ height: lastBlockHeight, dayId: id, isProcessed: input.isLastBlockProcessed ?? true });
  await Day.create({
    id,
    date: new Date(`${input.date}T00:00:00.000Z`),
    aktPrice: input.aktPrice === undefined ? 1 : input.aktPrice,
    firstBlockHeight,
    lastBlockHeight: isCompleted ? lastBlockHeight : null,
    lastBlockHeightYet: lastBlockHeight,
    aktPriceChanged: false
  });

  return { firstBlockHeight, lastBlockHeight };
}
