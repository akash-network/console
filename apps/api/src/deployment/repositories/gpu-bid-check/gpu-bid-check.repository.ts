import { and, countDistinct, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { type AbilityParams, BaseRepository } from "@src/core/repositories/base.repository";
import { TxService } from "@src/core/services";

type Table = ApiPgTables["GpuBidChecks"];
export type GpuBidCheckInput = Partial<Table["$inferInsert"]>;
export type GpuBidCheckInsert = Table["$inferInsert"];
export type GpuBidCheckOutput = Table["$inferSelect"];

export interface CheckedGpuModel {
  vendor: string;
  model: string;
}

export interface PricingBotCheckHistory extends CheckedGpuModel {
  provider: string;
  /** Checks of the model since the cutoff on which screening listed anyone. */
  checks: number;
  /** Of those checks, the ones on which screening listed this provider. */
  screenedChecks: number;
  bidSinceCutoff: boolean;
  lastBidAt: Date | null;
}

export interface UserDeploymentMisses extends CheckedGpuModel {
  provider: string;
  /** User deployments, told apart by deployer and dseq, since the provider's last bid on the model that screening listed it for and it did not bid on. */
  missedDeployments: number;
  /** The accounts behind those deployments, leaving out any recorded without one. */
  missedDeployers: number;
  bidSinceCutoff: boolean;
}

@singleton()
export class GpuBidCheckRepository extends BaseRepository<Table, GpuBidCheckInput, GpuBidCheckOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("GpuBidChecks") protected readonly table: Table,
    protected readonly txManager: TxService
  ) {
    super(pg, table, txManager, "GpuBidCheck", "GpuBidChecks");
  }

  accessibleBy(...abilityParams: AbilityParams) {
    return new GpuBidCheckRepository(this.pg, this.table, this.txManager).withAbility(...abilityParams) as this;
  }

  async insertMany(rows: GpuBidCheckInsert[]): Promise<void> {
    if (!rows.length) return;
    await this.cursor.insert(this.table).values(rows);
  }

  async deleteCheckedBefore(before: Date): Promise<void> {
    await this.cursor.delete(this.table).where(lt(this.table.checkedAt, before));
  }

  async findProvidersWithBidsSince({ vendor, model, since }: CheckedGpuModel & { since: Date }): Promise<string[]> {
    const rows = await this.cursor
      .selectDistinct({ provider: this.table.provider })
      .from(this.table)
      .where(
        and(
          sql`lower(${this.table.vendor}) = ${vendor.toLowerCase()}`,
          sql`lower(${this.table.model}) = ${model.toLowerCase()}`,
          eq(this.table.bid, true),
          gte(this.table.checkedAt, since)
        )
      );

    return rows.map(row => row.provider);
  }

  async findPricingBotHistory({
    providers,
    models,
    since,
    lastBidSince
  }: {
    providers: string[];
    models: CheckedGpuModel[];
    since: Date;
    lastBidSince: Date;
  }): Promise<PricingBotCheckHistory[]> {
    if (!providers.length || !models.length) return [];

    const isPricingBotCheckOfRequestedModel = and(
      eq(this.table.source, "pricing-bot"),
      or(...models.map(({ vendor, model }) => and(eq(this.table.vendor, vendor), eq(this.table.model, model))))
    );
    const isSinceCutoff = gte(this.table.checkedAt, since);
    const isSinceLastBidCutoff = gte(this.table.checkedAt, lastBidSince);

    const modelChecks = this.cursor
      .select({ vendor: this.table.vendor, model: this.table.model, checks: countDistinct(this.table.dseq).as("checks") })
      .from(this.table)
      .where(and(isPricingBotCheckOfRequestedModel, isSinceCutoff, eq(this.table.screened, true)))
      .groupBy(this.table.vendor, this.table.model)
      .as("model_checks");

    return this.cursor
      .select({
        provider: this.table.provider,
        vendor: this.table.vendor,
        model: this.table.model,
        checks: sql<number>`coalesce(${modelChecks.checks}, 0)`.mapWith(Number),
        screenedChecks: sql<number>`count(distinct ${this.table.dseq}) filter (where ${this.table.screened} and ${isSinceCutoff})`.mapWith(Number),
        bidSinceCutoff: sql<boolean>`coalesce(bool_or(${this.table.bid} and ${isSinceCutoff}), false)`,
        lastBidAt: sql<Date | null>`max(${this.table.checkedAt}) filter (where ${this.table.bid} and ${isSinceLastBidCutoff})`.mapWith(this.table.checkedAt)
      })
      .from(this.table)
      .leftJoin(modelChecks, and(eq(modelChecks.vendor, this.table.vendor), eq(modelChecks.model, this.table.model)))
      .where(and(isPricingBotCheckOfRequestedModel, inArray(this.table.provider, providers)))
      .groupBy(this.table.provider, this.table.vendor, this.table.model, modelChecks.checks);
  }

  /** Compares models case-insensitively, since user deployment checks record them lowercased and the pricing bot records them as provider inventory names them. */
  async findUserDeploymentMissesSinceLastBid({
    providers,
    models,
    since
  }: {
    providers: string[];
    models: CheckedGpuModel[];
    since: Date;
  }): Promise<UserDeploymentMisses[]> {
    if (!providers.length || !models.length) return [];

    const lowerVendor = () => sql<string>`lower(${this.table.vendor})`;
    const lowerModel = () => sql<string>`lower(${this.table.model})`;

    const isRequestedCheckSinceCutoff = and(
      inArray(this.table.provider, providers),
      or(...models.map(({ vendor, model }) => and(eq(lowerVendor(), vendor.toLowerCase()), eq(lowerModel(), model.toLowerCase())))),
      gte(this.table.checkedAt, since)
    );

    const isUserDeploymentMiss = and(eq(this.table.source, "user-deployment"), eq(this.table.screened, true), eq(this.table.bid, false));

    const requestedChecks = this.cursor
      .select({
        provider: this.table.provider,
        vendor: lowerVendor().as("lower_vendor"),
        model: lowerModel().as("lower_model"),
        deployer: this.table.deployer,
        dseq: this.table.dseq,
        checkedAt: this.table.checkedAt,
        isMiss: sql<boolean>`${isUserDeploymentMiss}`.as("is_miss"),
        lastBidAt:
          sql<Date | null>`max(${this.table.checkedAt}) filter (where ${this.table.bid}) over (partition by ${this.table.provider}, ${lowerVendor()}, ${lowerModel()})`.as(
            "last_bid_at"
          )
      })
      .from(this.table)
      .where(isRequestedCheckSinceCutoff)
      .as("requested_checks");

    const isMissSinceLastBid = sql`${requestedChecks.isMiss} and (${requestedChecks.lastBidAt} is null or ${requestedChecks.checkedAt} > ${requestedChecks.lastBidAt})`;

    return this.cursor
      .select({
        provider: requestedChecks.provider,
        vendor: requestedChecks.vendor,
        model: requestedChecks.model,
        missedDeployments: sql<number>`count(distinct (${requestedChecks.deployer}, ${requestedChecks.dseq})) filter (where ${isMissSinceLastBid})`.mapWith(
          Number
        ),
        missedDeployers: sql<number>`count(distinct ${requestedChecks.deployer}) filter (where ${isMissSinceLastBid})`.mapWith(Number),
        bidSinceCutoff: sql<boolean>`bool_or(${requestedChecks.lastBidAt} is not null)`
      })
      .from(requestedChecks)
      .groupBy(requestedChecks.provider, requestedChecks.vendor, requestedChecks.model);
  }
}
