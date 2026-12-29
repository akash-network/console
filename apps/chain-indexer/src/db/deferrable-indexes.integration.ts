import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { DEFERRABLE_INDEXES } from "@src/db/deferrable-indexes";
import { CHAIN_DB } from "@src/providers/db.provider";

describe("DEFERRABLE_INDEXES", () => {
  it("creates every index exactly as the migrations define it", async () => {
    const { migratedDefinitions } = await setup();

    const definitions = DEFERRABLE_INDEXES.map(({ schema, name, createStatement }) => ({
      schema,
      name,
      definition: createStatement.replace("CREATE INDEX IF NOT EXISTS ", "CREATE INDEX ")
    }));

    expect(migratedDefinitions).toEqual(expect.arrayContaining(definitions));
  });

  async function setup() {
    const rows = await container.resolve(CHAIN_DB).execute<{
      schema: string;
      name: string;
      definition: string;
    }>(sql`SELECT schemaname AS schema, indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname IN ('cosmos', 'akash')`);
    return { migratedDefinitions: [...rows] };
  }
});
