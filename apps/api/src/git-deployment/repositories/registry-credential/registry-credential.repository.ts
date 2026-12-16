import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { TxService } from "@src/core/services";

type Table = ApiPgTables["RegistryCredentials"];
export type RegistryCredentialOutput = Table["$inferSelect"];

/** Read only by machines exchanging a credential for a registry token, never on a user's behalf, so no ability applies. */
@singleton()
export class RegistryCredentialRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("RegistryCredentials") private readonly table: Table,
    private readonly txManager: TxService
  ) {}

  async create(credential: { appId: string; secretHash: string }): Promise<RegistryCredentialOutput> {
    const [row] = await this.#cursor.insert(this.table).values(credential).returning();

    return row;
  }

  async findById(id: string): Promise<RegistryCredentialOutput | undefined> {
    const [row] = await this.#cursor.select().from(this.table).where(eq(this.table.id, id));

    return row;
  }

  /** Keeps the time of the first revocation when a credential is revoked again. */
  async revoke(id: string): Promise<void> {
    await this.#cursor
      .update(this.table)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(this.table.id, id), isNull(this.table.revokedAt)));
  }

  async revokeAllOfAppExcept(appId: string, keptId: string): Promise<void> {
    await this.#cursor
      .update(this.table)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(this.table.appId, appId), isNull(this.table.revokedAt), ne(this.table.id, keptId)));
  }

  get #cursor() {
    return this.txManager.getPgTx() || this.pg;
  }
}
