import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Blocks, ValidatorPowerDays, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { ValidatorPowerHistoryService } from "@src/services/validator-power-history/validator-power-history.service";

describe(ValidatorPowerHistoryService.name, () => {
  it("follows a validator's power up to the latest block's day, from what it was before the period", async () => {
    const { service } = await setup();

    expect(await service.getByOperatorAddress("akashvaloper1alpha", 3)).toEqual({
      startsOn: "2026-11-01",
      points: [
        { day: "2026-12-03", power: 60, share: 0.6 },
        { day: "2026-12-04", power: 60, share: 0.75 },
        { day: "2026-12-05", power: 0, share: 0 }
      ]
    });
  });

  it("starts with the first recorded day when the period reaches further back", async () => {
    const { service } = await setup();

    const { startsOn, points } = await service.listNetwork(365);

    expect(startsOn).toBe("2026-11-01");
    expect(points).toHaveLength(35);
    expect(points[0]).toEqual({ day: "2026-11-01", power: 10, validators: 1, top1: 1, top5: 1, top10: 1, validatorsToHalt: 1 });
    expect(points.at(-1)).toMatchObject({ day: "2026-12-05", power: 20, validators: 1 });
  });

  it("has no power for a validator without a consensus address and knows no unindexed one", async () => {
    const { service } = await setup();

    expect((await service.getByOperatorAddress("akashvaloper1gamma", 1))?.points).toEqual([{ day: "2026-12-05", power: 0, share: 0 }]);
    expect(await service.getByOperatorAddress("akashvaloper1unknown", 1)).toBeNull();
  });

  it("is empty before anything is recorded", async () => {
    const { service, db } = await setup();
    await db.delete(ValidatorPowerDays);

    expect(await service.listNetwork(30)).toEqual({ startsOn: null, points: [] });
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [ValidatorPowerDays, Blocks, Validators]) await db.delete(table);
    await db
      .insert(Validators)
      .values([
        { operatorAddress: "akashvaloper1alpha", hexAddress: "AA" },
        { operatorAddress: "akashvaloper1beta", hexAddress: "BB" },
        { operatorAddress: "akashvaloper1gamma" }
      ]);
    await db.insert(Blocks).values(
      ["2026-11-01T10:00:00Z", "2026-12-05T10:00:00Z"].map((datetime, height) => ({
        height: height + 1,
        datetime: new Date(datetime),
        hash: Buffer.from(`0${height}`, "hex"),
        proposerAddress: "AA",
        txCount: 0
      }))
    );
    await db.insert(ValidatorPowerDays).values(
      [
        ["AA", "2026-11-01", 10],
        ["AA", "2026-12-01", 60],
        ["BB", "2026-12-02", 40],
        ["BB", "2026-12-04", 20],
        ["AA", "2026-12-05", 0]
      ].map(([hexAddress, day, power], height) => ({ hexAddress: String(hexAddress), day: String(day), power: Number(power), height }))
    );

    return { service: new ValidatorPowerHistoryService(db), db };
  }
});
