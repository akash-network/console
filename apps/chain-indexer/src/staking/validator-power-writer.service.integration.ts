import { asc } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { ValidatorPowerDays } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { ValidatorPowerDay } from "@src/staking/validator-power";
import { ValidatorPowerWriter } from "@src/staking/validator-power-writer.service";

describe(ValidatorPowerWriter.name, () => {
  it("keeps the power of a day's highest block, in whichever order the blocks come", async () => {
    const { write, readDays } = await setup();

    await write([dayOf({ height: 20, power: 200 }), dayOf({ hexAddress: "BB", height: 5, power: 7 })]);
    await write([dayOf({ height: 10, power: 100 }), dayOf({ day: "2026-12-02", height: 30, power: 300 })]);
    await write([dayOf({ hexAddress: "BB", height: 6, power: 0 })]);

    expect(await readDays()).toEqual([
      { hexAddress: "AA", day: "2026-12-01", power: 200, height: 20 },
      { hexAddress: "AA", day: "2026-12-02", power: 300, height: 30 },
      { hexAddress: "BB", day: "2026-12-01", power: 0, height: 6 }
    ]);
  });

  function dayOf(input: Partial<ValidatorPowerDay>): ValidatorPowerDay {
    return { hexAddress: "AA", day: "2026-12-01", power: 1, height: 1, ...input };
  }

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(ValidatorPowerDays);
    const writer = container.resolve(ValidatorPowerWriter);

    return {
      write: (days: ValidatorPowerDay[]) => db.transaction(tx => writer.write(tx, days)),
      readDays: () => db.select().from(ValidatorPowerDays).orderBy(asc(ValidatorPowerDays.hexAddress), asc(ValidatorPowerDays.day))
    };
  }
});
