import { and, desc, eq, getTableColumns, inArray, isNotNull, or, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { type AbilityParams, BaseRepository } from "@src/core/repositories/base.repository";
import { TxService } from "@src/core/services";
import type { AppBuildStatus } from "@src/git-deployment/model-schemas";

type Table = ApiPgTables["AppBuilds"];
export type AppBuildInput = Partial<Table["$inferInsert"]>;
export type AppBuildOutput = Table["$inferSelect"];
export type AppBuildSummary = Omit<AppBuildOutput, "logs" | "reportTokenHash" | "registrySecretHash">;
export type ImageHoldingBuild = Pick<AppBuildOutput, "id" | "status" | "image" | "createdAt">;

export const UNFINISHED_BUILD_STATUSES: readonly AppBuildStatus[] = ["queued", "building", "deploying"];

/** Rows are reached through their App, whose repository applies the caller's organization and project scope. */
@singleton()
export class AppBuildRepository extends BaseRepository<Table, AppBuildInput, AppBuildOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("AppBuilds") protected readonly table: Table,
    protected readonly txManager: TxService
  ) {
    super(pg, table, txManager, "AppBuild", "AppBuilds");
  }

  accessibleBy(...abilityParams: AbilityParams) {
    return new AppBuildRepository(this.pg, this.table, this.txManager).withAbility(...abilityParams) as this;
  }

  async findNewestFirstByAppId(appId: string, limit: number): Promise<AppBuildSummary[]> {
    return await this.cursor
      .select(summaryColumnsOf(this.table))
      .from(this.table)
      .where(eq(this.table.appId, appId))
      .orderBy(desc(this.table.createdAt))
      .limit(limit);
  }

  async findUnfinishedByAppId(appId: string): Promise<AppBuildOutput[]> {
    return await this.cursor
      .select()
      .from(this.table)
      .where(and(eq(this.table.appId, appId), inArray(this.table.status, [...UNFINISHED_BUILD_STATUSES])));
  }

  /** Every build that holds an image or, not finished yet, may still push one, newest first. */
  async findImageHoldersNewestFirstByAppId(appId: string): Promise<ImageHoldingBuild[]> {
    const { id, status, image, createdAt } = this.table;

    return await this.cursor
      .select({ id, status, image, createdAt })
      .from(this.table)
      .where(and(eq(this.table.appId, appId), or(isNotNull(image), inArray(status, [...UNFINISHED_BUILD_STATUSES]))))
      .orderBy(desc(createdAt), desc(id));
  }

  async clearImages(ids: string[]): Promise<void> {
    if (!ids.length) return;

    await this.cursor
      .update(this.table)
      .set({ image: null, updatedAt: sql`now()` })
      .where(inArray(this.table.id, ids));
  }

  /** Moves a build on only from the statuses named, so two writers racing on one build cannot both win. */
  async transition(id: string, from: readonly AppBuildStatus[], payload: AppBuildInput): Promise<AppBuildOutput | undefined> {
    const [row] = await this.cursor
      .update(this.table)
      .set({ ...payload, updatedAt: sql`now()` })
      .where(and(eq(this.table.id, id), inArray(this.table.status, [...from])))
      .returning();

    return row;
  }

  /** Records that the build was heard from, which is how a build that went silent is told apart from one still working. */
  async touch(id: string): Promise<void> {
    await this.cursor
      .update(this.table)
      .set({ updatedAt: sql`now()` })
      .where(eq(this.table.id, id));
  }

  /** Appends only when the build has sent exactly `receivedBytes` so far, so a chunk applied by an earlier attempt is not applied twice. */
  async appendLogs(id: string, { receivedBytes, text, chunkBytes }: { receivedBytes: number; text: string; chunkBytes: number }): Promise<boolean> {
    const rows = await this.cursor
      .update(this.table)
      .set({ logs: sql`${this.table.logs} || ${text}`, logsReceivedBytes: receivedBytes + chunkBytes, updatedAt: sql`now()` })
      .where(and(eq(this.table.id, id), eq(this.table.logsReceivedBytes, receivedBytes)))
      .returning({ id: this.table.id });

    return rows.length > 0;
  }
}

function summaryColumnsOf(table: Table) {
  const { logs: _logs, reportTokenHash: _reportTokenHash, registrySecretHash: _registrySecretHash, ...columns } = getTableColumns(table);

  return columns;
}
