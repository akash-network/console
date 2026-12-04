import { eq, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";

type SignedTransactionAuditCursorsTable = ApiPgTables["SignedTransactionAuditCursors"];

@singleton()
export class SignedTransactionAuditCursorRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("SignedTransactionAuditCursors") private readonly table: SignedTransactionAuditCursorsTable
  ) {}

  async findHeight(network: string): Promise<number | undefined> {
    const [cursor] = await this.pg.select({ height: this.table.height }).from(this.table).where(eq(this.table.network, network));

    return cursor?.height;
  }

  async saveHeight(network: string, height: number): Promise<void> {
    await this.pg
      .insert(this.table)
      .values({ network, height })
      .onConflictDoUpdate({ target: this.table.network, set: { height, updatedAt: sql`now()` } });
  }
}
