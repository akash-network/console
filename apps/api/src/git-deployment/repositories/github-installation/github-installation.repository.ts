import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { OrgScopedRepository } from "@src/core/repositories/org-scoped.repository";
import { TxService } from "@src/core/services";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";

type Table = ApiPgTables["GithubInstallations"];
export type GithubInstallationInput = Partial<Table["$inferInsert"]>;
export type GithubInstallationOutput = Table["$inferSelect"];

type ConnectedInstallation = Pick<GithubInstallationOutput, "installationId" | "accountLogin" | "accountType"> & { userId: string };

/** Narrowed to the active organization on every request; webhooks, which carry no organization, read across them. */
@singleton()
export class GithubInstallationRepository extends OrgScopedRepository<Table, GithubInstallationInput, GithubInstallationOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("GithubInstallations") protected readonly table: Table,
    protected readonly txManager: TxService,
    protected readonly executionContextService: ExecutionContextService
  ) {
    super(pg, table, txManager, executionContextService, "GithubInstallation", "GithubInstallations");
  }

  protected newInstance() {
    return new GithubInstallationRepository(this.pg, this.table, this.txManager, this.executionContextService) as this;
  }

  async findConnected(): Promise<GithubInstallationOutput[]> {
    return await this.cursor
      .select()
      .from(this.table)
      .where(this.whereInOrganization(isNull(this.table.removedAt)))
      .orderBy(asc(this.table.accountLogin));
  }

  async findConnectedById(id: string): Promise<GithubInstallationOutput | undefined> {
    const [row] = await this.cursor
      .select()
      .from(this.table)
      .where(this.whereInOrganization(and(eq(this.table.id, id), isNull(this.table.removedAt))))
      .limit(1);

    return row;
  }

  /** Connecting again after GitHub reported the installation removed brings the same row back, so its Apps reconnect with it. */
  async connect(installation: ConnectedInstallation): Promise<GithubInstallationOutput> {
    const values = await this.attributeToRequiredOrganization(installation);
    const [row] = await this.cursor
      .insert(this.table)
      .values(values)
      .onConflictDoUpdate({
        target: [this.table.organizationId, this.table.installationId],
        set: { accountLogin: values.accountLogin, accountType: values.accountType, userId: values.userId, removedAt: null, updatedAt: sql`now()` }
      })
      .returning();

    return row;
  }

  async findByInstallationIdAcrossOrganizations(installationId: string): Promise<GithubInstallationOutput[]> {
    return await this.cursor.select().from(this.table).where(eq(this.table.installationId, installationId));
  }

  async markRemovedAcrossOrganizations(installationId: string): Promise<void> {
    await this.cursor
      .update(this.table)
      .set({ removedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(this.table.installationId, installationId));
  }
}
