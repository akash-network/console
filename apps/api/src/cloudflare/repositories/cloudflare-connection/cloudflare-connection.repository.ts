import { and, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import createError from "http-errors";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { getPostgresError } from "@src/core/repositories/base.repository";
import { OrgScopedRepository } from "@src/core/repositories/org-scoped.repository";
import { TxService } from "@src/core/services";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";

type Table = ApiPgTables["CloudflareConnections"];
export type CloudflareConnectionInput = Partial<Table["$inferInsert"]>;
export type CloudflareConnectionOutput = Table["$inferSelect"];

export type SealedCloudflareGrant = { sealedToken: string; sealedRefreshToken: string; accessTokenExpiresAt: Date };
type SealedApiToken = { sealedToken: string; tokenExpiresAt: Date | null };
type ConnectionToSave = Pick<CloudflareConnectionOutput, "zones"> & { organizationId: string; connectedByUserId: string } & (
    | SealedApiToken
    | SealedCloudflareGrant
  );

const LOCK_NOT_AVAILABLE_CODE = "55P03";
export const CLOUDFLARE_CONNECTION_BUSY_ERROR_CODE = "cloudflare_connection_busy";

const WITHOUT_EARLIER_CREDENTIALS = { tokenExpiresAt: null, sealedRefreshToken: null, accessTokenExpiresAt: null, refusedAt: null };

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

  /** Every organization's authorization that has to be renewed before Cloudflare answers again. */
  async findLapsed(): Promise<CloudflareConnectionOutput[]> {
    const { sealedRefreshToken, accessTokenExpiresAt, refusedAt } = this.table;

    return await this.cursor
      .select()
      .from(this.table)
      .where(this.whereAccessibleBy(and(isNotNull(sealedRefreshToken), isNull(refusedAt), lte(accessTokenExpiresAt, new Date()))));
  }

  /** Holds the organization's connection until the transaction ends. The wait is bounded because the holder waits for Cloudflare while each request behind it keeps a database connection. */
  async lockByOrganization(organizationId: string): Promise<CloudflareConnectionOutput | undefined> {
    try {
      await this.cursor.execute(sql`SET LOCAL lock_timeout = '5s'`);
      const [connection] = await this.cursor
        .select()
        .from(this.table)
        .where(this.whereAccessibleBy(eq(this.table.organizationId, organizationId)))
        .for("no key update");

      return connection;
    } catch (error) {
      if (getPostgresError(error)?.code !== LOCK_NOT_AVAILABLE_CODE) throw error;

      throw createError(503, "Cloudflare is taking too long to answer. Try again in a few minutes.", { errorCode: CLOUDFLARE_CONNECTION_BUSY_ERROR_CODE });
    }
  }

  /** An organization holds one connection. Connecting again gives it a new id, so work begun with the earlier one can't write to it. */
  async save(connection: ConnectionToSave): Promise<CloudflareConnectionOutput> {
    const values = await this.attributeToRequiredOrganization({ ...WITHOUT_EARLIER_CREDENTIALS, ...connection });
    this.ability?.throwUnlessCanExecute(values);
    const { organizationId: _organizationId, ...replaced } = values;
    const [row] = await this.cursor
      .insert(this.table)
      .values(values)
      .onConflictDoUpdate({
        target: this.table.organizationId,
        set: { ...replaced, id: sql`uuid_generate_v4()`, createdAt: sql`now()`, updatedAt: sql`now()` }
      })
      .returning();

    return row;
  }
}
