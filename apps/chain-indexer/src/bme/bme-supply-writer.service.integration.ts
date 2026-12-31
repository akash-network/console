import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import type { BmeSupplyDelta } from "@src/bme/bme-supply-deriver";
import { BmeSupplyWriter } from "@src/bme/bme-supply-writer.service";
import { BmeSupplyTotals } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe(BmeSupplyWriter.name, () => {
  it("continues a later batch from the totals the earlier one stored", async () => {
    const { writer, db, readTotals } = await setup();

    await db.transaction(tx => writer.write(tx, [supplyDelta({ height: 10, vaultUaktReported: 300n, uactMinted: 19n })]));
    await db.transaction(tx =>
      writer.write(tx, [
        supplyDelta({ height: 20, uaktBurnedForUact: 30n, uactMinted: 18n }),
        supplyDelta({ height: 25, uactBurnedForUakt: 8n, uaktReminted: 12n })
      ])
    );

    expect(await readTotals()).toEqual([
      { height: 10, vaultUakt: "300", totalUaktBurnedForUact: "0", totalUactMinted: "19", totalUactBurnedForUakt: "0", totalUaktReminted: "0" },
      { height: 20, vaultUakt: "330", totalUaktBurnedForUact: "30", totalUactMinted: "37", totalUactBurnedForUakt: "0", totalUaktReminted: "0" },
      { height: 25, vaultUakt: "318", totalUaktBurnedForUact: "30", totalUactMinted: "37", totalUactBurnedForUakt: "8", totalUaktReminted: "12" }
    ]);
  });

  it("changes nothing when blocks below the latest row are committed again", async () => {
    const { writer, db, readTotals } = await setup();
    const firstBatch = [supplyDelta({ height: 10, uaktBurnedForUact: 5n, uactMinted: 7n }), supplyDelta({ height: 11, uaktBurnedForUact: 1n, uactMinted: 2n })];
    await db.transaction(tx => writer.write(tx, firstBatch));
    await db.transaction(tx => writer.write(tx, [supplyDelta({ height: 30, uaktReminted: 4n, uactBurnedForUakt: 3n })]));
    const before = await readTotals();

    await db.transaction(tx => writer.write(tx, firstBatch));
    await db.transaction(tx => writer.write(tx, [firstBatch[1]]));

    expect(await readTotals()).toEqual(before);
    expect(before.at(-1)).toEqual({
      height: 30,
      vaultUakt: "2",
      totalUaktBurnedForUact: "6",
      totalUactMinted: "9",
      totalUactBurnedForUakt: "3",
      totalUaktReminted: "4"
    });
  });

  function supplyDelta(overrides: Partial<BmeSupplyDelta>): BmeSupplyDelta {
    return {
      height: 100,
      uaktBurnedForUact: 0n,
      uactMinted: 0n,
      uactBurnedForUakt: 0n,
      uaktReminted: 0n,
      vaultUaktFunded: 0n,
      vaultUaktReported: null,
      ...overrides
    };
  }

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(BmeSupplyTotals);
    const readTotals = () => db.select().from(BmeSupplyTotals).orderBy(BmeSupplyTotals.height);

    return { writer: container.resolve(BmeSupplyWriter), db, readTotals };
  }
});
