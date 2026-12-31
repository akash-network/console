import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { INSERT_CHUNK_SIZE } from "@src/db/insert-chunk-size";
import { Accounts } from "@src/db/schema";
import { AccountInterner } from "@src/pipeline/balance/account-interner.service";
import type { ChainDatabase } from "@src/providers/db.provider";

describe(AccountInterner.name, () => {
  it("returns existing ids without inserting when every address is already interned", async () => {
    const { interner, insertedRows } = setup({
      selectResults: [
        [
          { id: 1, address: "akash1a" },
          { id: 2, address: "akash1b" }
        ]
      ]
    });

    const ids = await interner.resolve(["akash1a", "akash1b"]);

    expect(ids).toEqual(
      new Map([
        ["akash1a", 1],
        ["akash1b", 2]
      ])
    );
    expect(insertedRows).toEqual([]);
  });

  it("inserts only the missing addresses and merges the returned ids", async () => {
    const { interner, insertedRows } = setup({ selectResults: [[{ id: 1, address: "akash1a" }]], insertReturning: [{ id: 2, address: "akash1b" }] });

    const ids = await interner.resolve(["akash1a", "akash1b"]);

    expect(insertedRows).toEqual([{ table: Accounts, rows: [{ address: "akash1b" }] }]);
    expect(ids).toEqual(
      new Map([
        ["akash1a", 1],
        ["akash1b", 2]
      ])
    );
  });

  it("re-selects addresses lost to a concurrent insert", async () => {
    const { interner } = setup({ selectResults: [[], [{ id: 5, address: "akash1c" }]], insertReturning: [] });

    const ids = await interner.resolve(["akash1c"]);

    expect(ids).toEqual(new Map([["akash1c", 5]]));
  });

  it("dedups repeated addresses so each is interned once", async () => {
    const { interner, insertedRows } = setup({ selectResults: [[]], insertReturning: [{ id: 1, address: "akash1a" }] });

    await interner.resolve(["akash1a", "akash1a"]);

    expect(insertedRows).toEqual([{ table: Accounts, rows: [{ address: "akash1a" }] }]);
  });

  it("chunks the existence lookup so a batch past the bind-parameter limit stays within it", async () => {
    const addresses = Array.from({ length: INSERT_CHUNK_SIZE + 1 }, (_, index) => `akash1_${index}`);
    const firstChunk = addresses.slice(0, INSERT_CHUNK_SIZE).map((address, index) => ({ id: index + 1, address }));
    const secondChunk = addresses.slice(INSERT_CHUNK_SIZE).map((address, index) => ({ id: INSERT_CHUNK_SIZE + 1 + index, address }));
    const { interner, insertedRows, selectCount } = setup({ selectResults: [firstChunk, secondChunk] });

    const ids = await interner.resolve(addresses);

    expect(selectCount()).toBe(2);
    expect(insertedRows).toEqual([]);
    expect(ids.size).toBe(addresses.length);
  });

  it("does nothing for an empty address set", async () => {
    const { interner, insertedRows, selectCount } = setup();

    const ids = await interner.resolve([]);

    expect(ids.size).toBe(0);
    expect(insertedRows).toEqual([]);
    expect(selectCount()).toBe(0);
  });

  describe("cached ids", () => {
    it("asks the database only for addresses it has not resolved before", async () => {
      const { interner, selectedAddresses } = setup({ selectResults: [[{ id: 1, address: "akash1a" }], [{ id: 2, address: "akash1b" }]] });
      await interner.resolve(["akash1a"]);

      const ids = await interner.resolve(["akash1a", "akash1b"]);

      expect(ids).toEqual(
        new Map([
          ["akash1a", 1],
          ["akash1b", 2]
        ])
      );
      expect(selectedAddresses()).toEqual([["akash1a"], ["akash1b"]]);
    });

    it("queries nothing when every address is cached", async () => {
      const { interner, selectCount } = setup({ selectResults: [[{ id: 1, address: "akash1a" }]] });
      await interner.resolve(["akash1a"]);

      const ids = await interner.resolve(["akash1a"]);

      expect(ids).toEqual(new Map([["akash1a", 1]]));
      expect(selectCount()).toBe(1);
    });

    it("caches the ids of addresses it inserted", async () => {
      const { interner, insertedRows, selectCount } = setup({ selectResults: [[]], insertReturning: [{ id: 3, address: "akash1new" }] });
      await interner.resolve(["akash1new"]);

      const ids = await interner.resolve(["akash1new"]);

      expect(ids).toEqual(new Map([["akash1new", 3]]));
      expect(insertedRows).toHaveLength(1);
      expect(selectCount()).toBe(1);
    });

    it("caches nothing from a lookup that failed", async () => {
      const { interner, selectCount } = setup({ selectResults: [new Error("connection reset"), [{ id: 1, address: "akash1a" }]] });
      await expect(interner.resolve(["akash1a"])).rejects.toThrow("connection reset");

      const ids = await interner.resolve(["akash1a"]);

      expect(ids).toEqual(new Map([["akash1a", 1]]));
      expect(selectCount()).toBe(2);
    });
  });

  function setup(input?: { selectResults?: Array<Array<{ id: number; address: string }> | Error>; insertReturning?: Array<{ id: number; address: string }> }) {
    const selectResults = [...(input?.selectResults ?? [[]])];
    const insertedRows: Array<{ table: unknown; rows: unknown }> = [];
    const selectWheres: unknown[] = [];

    const dbFake = {
      select: () => ({
        from: () => ({
          where: (where: unknown) => {
            selectWheres.push(where);
            const result = selectResults.shift() ?? [];
            return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
          }
        })
      }),
      insert: (table: unknown) => ({
        values: (rows: unknown) => {
          insertedRows.push({ table, rows });
          return { onConflictDoNothing: () => ({ returning: () => Promise.resolve(input?.insertReturning ?? []) }) };
        }
      })
    };

    const interner = new AccountInterner(dbFake as unknown as ChainDatabase);
    return {
      interner,
      insertedRows,
      selectCount: () => selectWheres.length,
      selectedAddresses: () => selectWheres.map(where => new PgDialect().sqlToQuery(where as SQL).params)
    };
  }
});
