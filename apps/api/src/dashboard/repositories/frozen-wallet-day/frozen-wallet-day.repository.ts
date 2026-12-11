import { asc, eq, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { type AbilityParams, BaseRepository } from "@src/core/repositories/base.repository";
import { TxService } from "@src/core/services";

type Table = ApiPgTables["FrozenWalletDays"];
export type FrozenWalletDayInput = Partial<Table["$inferInsert"]>;
export type FrozenWalletDayOutput = Table["$inferSelect"];
export type FrozenWalletsOfDay = Pick<
  FrozenWalletDayOutput,
  "network" | "date" | "walletCount" | "ownerFrozenWalletCount" | "liquidUakt" | "stakedUakt" | "unbondingUakt" | "heldUakt"
>;
export type FrozenWalletDaySnapshot = Omit<FrozenWalletsOfDay, "network"> & Pick<FrozenWalletDayOutput, "updatedAt">;

@singleton()
export class FrozenWalletDayRepository extends BaseRepository<Table, FrozenWalletDayInput, FrozenWalletDayOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("FrozenWalletDays") protected readonly table: Table,
    protected readonly txManager: TxService
  ) {
    super(pg, table, txManager, "FrozenWalletDay", "FrozenWalletDays");
  }

  accessibleBy(...abilityParams: AbilityParams) {
    return new FrozenWalletDayRepository(this.pg, this.table, this.txManager).withAbility(...abilityParams) as this;
  }

  async upsert(day: FrozenWalletsOfDay): Promise<void> {
    await this.cursor
      .insert(this.table)
      .values(day)
      .onConflictDoUpdate({
        target: [this.table.network, this.table.date],
        set: {
          walletCount: sql`excluded.wallet_count`,
          ownerFrozenWalletCount: sql`excluded.owner_frozen_wallet_count`,
          liquidUakt: sql`excluded.liquid_uakt`,
          stakedUakt: sql`excluded.staked_uakt`,
          unbondingUakt: sql`excluded.unbonding_uakt`,
          heldUakt: sql`excluded.held_uakt`,
          updatedAt: sql`now()`
        }
      });
  }

  async findAllOf(network: string): Promise<FrozenWalletDaySnapshot[]> {
    return await this.cursor
      .select({
        date: this.table.date,
        walletCount: this.table.walletCount,
        ownerFrozenWalletCount: this.table.ownerFrozenWalletCount,
        liquidUakt: this.table.liquidUakt,
        stakedUakt: this.table.stakedUakt,
        unbondingUakt: this.table.unbondingUakt,
        heldUakt: this.table.heldUakt,
        updatedAt: this.table.updatedAt
      })
      .from(this.table)
      .where(eq(this.table.network, network))
      .orderBy(asc(this.table.date));
  }
}
