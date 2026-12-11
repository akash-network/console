import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import type { BmeSupplyDelta } from "@src/bme/bme-supply-deriver";
import { BmeSupplyWriter } from "@src/bme/bme-supply-writer.service";
import { BmeSupplyTotals } from "@src/db/schema";
import type { ChainTransaction } from "@src/providers/db.provider";

type TotalsRow = typeof BmeSupplyTotals.$inferSelect;

describe(BmeSupplyWriter.name, () => {
  it("writes nothing and reads nothing for a batch without supply movements", async () => {
    const { writer, tx, insertedRows, baselineReads } = setup();

    await writer.write(tx, []);

    expect(insertedRows).toEqual([]);
    expect(baselineReads).toEqual([]);
  });

  it("starts every total at zero when no row precedes the batch", async () => {
    const { writer, tx, insertedRows } = setup();

    await writer.write(tx, [
      supplyDelta({ height: 10, uaktBurnedForUact: 9n, uactMinted: 15n, uactBurnedForUakt: 4n, uaktReminted: 3n, vaultUaktFunded: 100n })
    ]);

    expect(insertedRows).toEqual([
      { height: 10, vaultUakt: "106", totalUaktBurnedForUact: "9", totalUactMinted: "15", totalUactBurnedForUakt: "4", totalUaktReminted: "3" }
    ]);
  });

  it("adds a block's movements onto the last row below the batch", async () => {
    const { writer, tx, insertedRows, baselineReads } = setup({
      baseline: { height: 90, vaultUakt: "1000", totalUaktBurnedForUact: "700", totalUactMinted: "800", totalUactBurnedForUakt: "60", totalUaktReminted: "50" }
    });

    await writer.write(tx, [
      supplyDelta({ height: 100, uaktBurnedForUact: 30n, uactMinted: 40n, uactBurnedForUakt: 5n, uaktReminted: 7n, vaultUaktFunded: 2n })
    ]);

    expect(insertedRows).toEqual([
      { height: 100, vaultUakt: "1025", totalUaktBurnedForUact: "730", totalUactMinted: "840", totalUactBurnedForUakt: "65", totalUaktReminted: "57" }
    ]);
    expect(baselineReads).toEqual([
      {
        table: BmeSupplyTotals,
        where: { sql: '"akash"."bme_supply_totals"."height" < $1', params: [100] },
        orderBy: { sql: '"akash"."bme_supply_totals"."height" desc', params: [] },
        limit: 1
      }
    ]);
  });

  it("carries the totals from one block of the batch to the next", async () => {
    const { writer, tx, insertedRows } = setup();

    await writer.write(tx, [
      supplyDelta({ height: 10, uaktBurnedForUact: 9n, uactMinted: 15n }),
      supplyDelta({ height: 14, uactBurnedForUakt: 4n, uaktReminted: 3n }),
      supplyDelta({ height: 15, vaultUaktFunded: -6n })
    ]);

    expect(insertedRows).toEqual([
      { height: 10, vaultUakt: "9", totalUaktBurnedForUact: "9", totalUactMinted: "15", totalUactBurnedForUakt: "0", totalUaktReminted: "0" },
      { height: 14, vaultUakt: "6", totalUaktBurnedForUact: "9", totalUactMinted: "15", totalUactBurnedForUakt: "4", totalUaktReminted: "3" },
      { height: 15, vaultUakt: "0", totalUaktBurnedForUact: "9", totalUactMinted: "15", totalUactBurnedForUakt: "4", totalUaktReminted: "3" }
    ]);
  });

  it("replaces the vault balance with the one the chain reported, ignoring the block's own movements", async () => {
    const { writer, tx, insertedRows } = setup({
      baseline: { height: 90, vaultUakt: "1000", totalUaktBurnedForUact: "700", totalUactMinted: "800", totalUactBurnedForUakt: "60", totalUaktReminted: "50" }
    });

    await writer.write(tx, [
      supplyDelta({ height: 100, uaktBurnedForUact: 30n, uaktReminted: 7n, vaultUaktFunded: 2n, vaultUaktReported: 300n }),
      supplyDelta({ height: 101, vaultUaktReported: 0n }),
      supplyDelta({ height: 102, vaultUaktFunded: 5n })
    ]);

    expect(insertedRows.map(row => row.vaultUakt)).toEqual(["300", "0", "5"]);
    expect(insertedRows[0]).toEqual(expect.objectContaining({ totalUaktBurnedForUact: "730", totalUaktReminted: "57" }));
  });

  it("keeps amounts beyond the safe integer range exact", async () => {
    const { writer, tx, insertedRows } = setup({
      baseline: {
        height: 1,
        vaultUakt: "90071992547409930000",
        totalUaktBurnedForUact: "90071992547409930001",
        totalUactMinted: "90071992547409930002",
        totalUactBurnedForUakt: "90071992547409930003",
        totalUaktReminted: "90071992547409930004"
      }
    });

    await writer.write(tx, [supplyDelta({ height: 2, uaktBurnedForUact: 1n, uactMinted: 1n, uactBurnedForUakt: 1n, uaktReminted: 1n, vaultUaktFunded: 1n })]);

    expect(insertedRows).toEqual([
      {
        height: 2,
        vaultUakt: "90071992547409930001",
        totalUaktBurnedForUact: "90071992547409930002",
        totalUactMinted: "90071992547409930003",
        totalUactBurnedForUakt: "90071992547409930004",
        totalUaktReminted: "90071992547409930005"
      }
    ]);
  });

  it("ignores rows that already exist so a re-committed block changes nothing", async () => {
    const { writer, tx, conflictPolicies } = setup();

    await writer.write(tx, [supplyDelta({ height: 10, uactMinted: 15n })]);

    expect(conflictPolicies).toEqual(["doNothing"]);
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

  function setup(input: { baseline?: TotalsRow } = {}) {
    const dialect = new PgDialect();
    const render = (fragment: SQL) => {
      const { sql, params } = dialect.sqlToQuery(fragment);
      return { sql, params };
    };
    const insertedRows: Record<string, unknown>[] = [];
    const conflictPolicies: string[] = [];
    const baselineReads: Array<{ table: unknown; where: { sql: string; params: unknown[] }; orderBy: { sql: string; params: unknown[] }; limit: number }> = [];

    const tx = {
      select: () => ({
        from: (table: unknown) => ({
          where: (where: SQL) => ({
            orderBy: (orderBy: SQL) => ({
              limit: async (limit: number) => {
                baselineReads.push({ table, where: render(where), orderBy: render(orderBy), limit });
                return input.baseline ? [input.baseline] : [];
              }
            })
          })
        })
      }),
      insert: () => ({
        values: (rows: Record<string, unknown>[]) => {
          insertedRows.push(...rows);
          return {
            onConflictDoNothing: async () => {
              conflictPolicies.push("doNothing");
            }
          };
        }
      })
    };

    return { writer: new BmeSupplyWriter(), tx: tx as unknown as ChainTransaction, insertedRows, conflictPolicies, baselineReads };
  }
});
