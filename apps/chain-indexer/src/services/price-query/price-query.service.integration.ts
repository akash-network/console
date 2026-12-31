import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { DailyPrices } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { PriceQueryService } from "@src/services/price-query/price-query.service";

describe(PriceQueryService.name, () => {
  it("lists a denom's closes oldest first within an inclusive window", async () => {
    const { service } = await setup();

    expect(await service.list({ denom: "uakt", from: "2026-12-02", to: "2026-12-03" })).toEqual([
      { date: "2026-12-02", price: "2.000000000000000000" },
      { date: "2026-12-03", price: "3.000000000000000000" }
    ]);
  });

  it("lists every kept close of the denom when the window is open", async () => {
    const { service } = await setup();

    expect((await service.list({ denom: "uakt" })).map(price => price.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(await service.list({ denom: "uusdc" })).toEqual([{ date: "2026-12-02", price: "1.000000000000000000" }]);
    expect(await service.list({ denom: "uact" })).toEqual([]);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(DailyPrices);
    await db.insert(DailyPrices).values([
      { date: "2026-12-04", denom: "uakt", price: "4" },
      { date: "2026-12-01", denom: "uakt", price: "1" },
      { date: "2026-12-02", denom: "uakt", price: "2" },
      { date: "2026-12-03", denom: "uakt", price: "3" },
      { date: "2026-12-02", denom: "uusdc", price: "1" }
    ]);

    return { service: new PriceQueryService(db) };
  }
});
