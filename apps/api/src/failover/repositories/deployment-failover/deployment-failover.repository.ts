import { and, count, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { OrgScopedRepository } from "@src/core/repositories/org-scoped.repository";
import { TxService } from "@src/core/services";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { DnsChange, FailoverOutcome, FailoverStatus } from "@src/failover/model-schemas";

type Table = ApiPgTables["DeploymentFailovers"];
export type DeploymentFailoverInput = Partial<Table["$inferInsert"]>;
export type DeploymentFailoverOutput = Table["$inferSelect"];

type NewFailover = Pick<
  Table["$inferInsert"],
  | "walletId"
  | "organizationId"
  | "userId"
  | "owner"
  | "dseq"
  | "gseq"
  | "reason"
  | "status"
  | "outcome"
  | "finishedAt"
  | "fromProvider"
  | "fromOseq"
  | "fromPrice"
  | "excludedProviders"
>;

type DeploymentKey = { owner: string; dseq: string };

export type EarlierMove = Pick<DeploymentFailoverOutput, "fromProvider" | "fromPrice" | "excludedProviders" | "createdAt" | "finishedAt">;

export type LatestFailover = Pick<DeploymentFailoverOutput, "owner" | "dseq" | "gseq" | "reason" | "status" | "outcome" | "fromProvider" | "fromOseq">;

type FailoverProgress = Partial<
  Pick<DeploymentFailoverOutput, "toProvider" | "toOseq" | "toPrice" | "chosenAt" | "bidsRequestedAt" | "excludedProviders" | "outcome">
>;

@singleton()
export class DeploymentFailoverRepository extends OrgScopedRepository<Table, DeploymentFailoverInput, DeploymentFailoverOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("DeploymentFailovers") protected readonly table: Table,
    protected readonly txManager: TxService,
    protected readonly executionContextService: ExecutionContextService
  ) {
    super(pg, table, txManager, executionContextService, "DeploymentFailover", "DeploymentFailovers");
  }

  protected newInstance() {
    return new DeploymentFailoverRepository(this.pg, this.table, this.txManager, this.executionContextService) as this;
  }

  /** Undefined when the placement is already moving, so two sweeps that see the same loss start one move. */
  async start(failover: NewFailover): Promise<DeploymentFailoverOutput | undefined> {
    const [row] = await this.cursor.insert(this.table).values(failover).onConflictDoNothing().returning();

    return row;
  }

  async findMoving(id: string): Promise<DeploymentFailoverOutput | undefined> {
    return await this.findOneBy({ id, status: "moving" });
  }

  async saveProgress(id: string, progress: FailoverProgress): Promise<DeploymentFailoverOutput> {
    const [row] = await this.cursor
      .update(this.table)
      .set({ ...progress, updatedAt: sql`now()` })
      .where(and(eq(this.table.id, id), isNull(this.table.finishedAt)))
      .returning();
    if (!row) throw new Error(`Failover ${id} is already finished`);

    return row;
  }

  /** Undefined when another run finished it first, so what follows a finished move happens once. */
  async finish(
    id: string,
    { status, outcome = null }: { status: Exclude<FailoverStatus, "moving">; outcome?: FailoverOutcome | null }
  ): Promise<DeploymentFailoverOutput | undefined> {
    const [row] = await this.cursor
      .update(this.table)
      .set({ status, outcome, finishedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(eq(this.table.id, id), isNull(this.table.finishedAt)))
      .returning();

    return row;
  }

  async saveDnsChanges(id: string, dnsChanges: DnsChange[]): Promise<void> {
    await this.cursor
      .update(this.table)
      .set({ dnsChanges, updatedAt: sql`now()` })
      .where(eq(this.table.id, id));
  }

  /** False when another run settled them first, so the owner is told about a move once. */
  async settleDnsChanges(id: string, dnsChanges: DnsChange[]): Promise<boolean> {
    const settled = await this.cursor
      .update(this.table)
      .set({ dnsChanges, updatedAt: sql`now()` })
      .where(and(eq(this.table.id, id), this.#hasUnsettledDns()))
      .returning({ id: this.table.id });

    return settled.length > 0;
  }

  /** Every move of the placement this one belongs to, newest first. */
  async findPlacementHistoryOf(id: string): Promise<DeploymentFailoverOutput[]> {
    const { owner, dseq, gseq } = this.table;
    const placement = this.cursor.select({ owner, dseq, gseq }).from(this.table).where(eq(this.table.id, id));

    return await this.cursor
      .select()
      .from(this.table)
      .where(inArray(sql`(${owner}, ${dseq}, ${gseq})`, placement))
      .orderBy(desc(this.table.createdAt));
  }

  async findAllMoving(): Promise<DeploymentFailoverOutput[]> {
    return await this.cursor.select().from(this.table).where(eq(this.table.status, "moving"));
  }

  /** Moves that landed since then with a domain still waiting, or whose domains were never looked at. */
  async findMovedWithPendingDns(since: Date): Promise<DeploymentFailoverOutput[]> {
    const { status, finishedAt } = this.table;

    return await this.cursor
      .select()
      .from(this.table)
      .where(and(eq(status, "moved"), gt(finishedAt, since), this.#hasUnsettledDns()));
  }

  #hasUnsettledDns() {
    const { dnsChanges } = this.table;

    return or(isNull(dnsChanges), sql`${dnsChanges} @> '[{"state":"pending"}]'::jsonb`);
  }

  /** The newest move of each placement of these deployments. */
  async findLatestOf(deployments: DeploymentKey[]): Promise<LatestFailover[]> {
    if (!deployments.length) return [];

    const { owner, dseq, gseq, reason, status, outcome, fromProvider, fromOseq, createdAt } = this.table;

    return await this.cursor
      .selectDistinctOn([owner, dseq, gseq], { owner, dseq, gseq, reason, status, outcome, fromProvider, fromOseq })
      .from(this.table)
      .where(
        inArray(
          sql`(${owner}, ${dseq})`,
          deployments.map(deployment => sql`(${deployment.owner}, ${deployment.dseq})`)
        )
      )
      .orderBy(owner, dseq, gseq, desc(createdAt));
  }

  async findHistoryOf({ owner, dseq }: DeploymentKey, limit: number): Promise<DeploymentFailoverOutput[]> {
    return await this.cursor
      .select()
      .from(this.table)
      .where(this.whereAccessibleBy(and(eq(this.table.owner, owner), eq(this.table.dseq, dseq))))
      .orderBy(desc(this.table.createdAt))
      .limit(limit);
  }

  /** What each move of the placement started from, oldest first. */
  async findEarlierMovesOf({ owner, dseq, gseq }: DeploymentKey & { gseq: number }): Promise<EarlierMove[]> {
    const { fromProvider, fromPrice, excludedProviders, createdAt, finishedAt } = this.table;

    return await this.cursor
      .select({ fromProvider, fromPrice, excludedProviders, createdAt, finishedAt })
      .from(this.table)
      .where(and(eq(this.table.owner, owner), eq(this.table.dseq, dseq), eq(this.table.gseq, gseq)))
      .orderBy(createdAt);
  }

  async countMovedSince({ owner, dseq }: DeploymentKey, since: Date): Promise<number> {
    const [row] = await this.cursor
      .select({ count: count() })
      .from(this.table)
      .where(and(eq(this.table.owner, owner), eq(this.table.dseq, dseq), eq(this.table.status, "moved"), gt(this.table.finishedAt, since)));

    return row.count;
  }
}
