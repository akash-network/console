import { and, count, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import createError, { isHttpError } from "http-errors";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { getPostgresError } from "@src/core/repositories/base.repository";
import { OrgScopedRepository } from "@src/core/repositories/org-scoped.repository";
import { TxService } from "@src/core/services";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";

type Table = ApiPgTables["Apps"];
export type AppInput = Partial<Table["$inferInsert"]>;
export type AppOutput = Table["$inferSelect"];

export const APP_BUSY_ERROR_CODE = "app_busy";

const LOCK_NOT_AVAILABLE_CODE = "55P03";

export function isAppBusy(error: unknown): boolean {
  return isHttpError(error) && error.errorCode === APP_BUSY_ERROR_CODE;
}

@singleton()
export class AppRepository extends OrgScopedRepository<Table, AppInput, AppOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("Apps") protected readonly table: Table,
    protected readonly txManager: TxService,
    protected readonly executionContextService: ExecutionContextService
  ) {
    super(pg, table, txManager, executionContextService, "App", "Apps");
  }

  protected newInstance() {
    return new AppRepository(this.pg, this.table, this.txManager, this.executionContextService) as this;
  }

  protected get filesIntoProjects() {
    return true;
  }

  /** Holds the App until the transaction ends. The wait is bounded because a deploy holding the lock needs a second connection, which requests queued behind it would otherwise keep from it. */
  async lockById(id: string): Promise<AppOutput | undefined> {
    try {
      await this.cursor.execute(sql`SET LOCAL lock_timeout = '5s'`);
      const [app] = await this.cursor
        .select()
        .from(this.table)
        .where(and(eq(this.table.id, id), this.whereAccessibleBy(undefined)))
        .for("update");

      return app;
    } catch (error) {
      if (getPostgresError(error)?.code !== LOCK_NOT_AVAILABLE_CODE) throw error;

      throw createError(409, "Another change to this Git deployment is still in progress. Try again in a moment.", { errorCode: APP_BUSY_ERROR_CODE });
    }
  }

  async findNewestFirst(): Promise<AppOutput[]> {
    return await this.cursor.select().from(this.table).where(this.whereAccessibleBy(undefined)).orderBy(desc(this.table.createdAt));
  }

  /** An App acts as the member who created it, so one in an organization that outlives that member's account is left with nobody to act as. */
  async countCreatedByOutside(userId: string, organizationIds: string[]): Promise<number> {
    const [{ total }] = await this.cursor
      .select({ total: count() })
      .from(this.table)
      .where(and(eq(this.table.userId, userId), organizationIds.length > 0 ? notInArray(this.table.organizationId, organizationIds) : undefined));

    return total;
  }

  async countCreatedByIn(userId: string, organizationId: string): Promise<number> {
    const [{ total }] = await this.cursor
      .select({ total: count() })
      .from(this.table)
      .where(and(eq(this.table.userId, userId), eq(this.table.organizationId, organizationId)));

    return total;
  }

  async countIn(organizationId: string): Promise<number> {
    const [{ total }] = await this.cursor.select({ total: count() }).from(this.table).where(eq(this.table.organizationId, organizationId));

    return total;
  }

  /** A push names a repository and the installation that saw it, which together find every App following that repository. */
  async findFollowing(repository: string, githubInstallationIds: string[]): Promise<AppOutput[]> {
    if (githubInstallationIds.length === 0) return [];

    return await this.cursor
      .select()
      .from(this.table)
      .where(and(eq(this.table.repository, repository), inArray(this.table.githubInstallationId, githubInstallationIds)));
  }
}
