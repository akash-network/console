import { sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { OrgScopedRepository } from "@src/core/repositories/org-scoped.repository";
import { TxService } from "@src/core/services";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";

type Table = ApiPgTables["CloudflareConnections"];
export type CloudflareConnectionInput = Partial<Table["$inferInsert"]>;
export type CloudflareConnectionOutput = Table["$inferSelect"];

type ConnectionToSave = Pick<CloudflareConnectionOutput, "sealedToken" | "zones" | "tokenExpiresAt"> & { organizationId: string; connectedByUserId: string };

@singleton()
export class CloudflareConnectionRepository extends OrgScopedRepository<Table, CloudflareConnectionInput, CloudflareConnectionOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("CloudflareConnections") protected readonly table: Table,
    protected readonly txManager: TxService,
    protected readonly executionContextService: ExecutionContextService
  ) {
    super(pg, table, txManager, executionContextService, "CloudflareConnection", "CloudflareConnections");
  }

  protected newInstance() {
    return new CloudflareConnectionRepository(this.pg, this.table, this.txManager, this.executionContextService) as this;
  }

  /** An organization holds one connection, so connecting again replaces the token and everything read with it. */
  async save(connection: ConnectionToSave): Promise<CloudflareConnectionOutput> {
    const values = await this.attributeToRequiredOrganization(connection);
    this.ability?.throwUnlessCanExecute(values);
    const { organizationId: _organizationId, ...replaced } = values;
    const [row] = await this.cursor
      .insert(this.table)
      .values(values)
      .onConflictDoUpdate({ target: this.table.organizationId, set: { ...replaced, createdAt: sql`now()`, updatedAt: sql`now()` } })
      .returning();

    return row;
  }
}
