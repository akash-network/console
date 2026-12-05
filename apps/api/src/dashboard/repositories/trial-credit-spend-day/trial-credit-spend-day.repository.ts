import { asc, desc, eq, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { type AbilityParams, BaseRepository } from "@src/core/repositories/base.repository";
import { TxService } from "@src/core/services";

type Table = ApiPgTables["TrialCreditSpendDays"];
export type TrialCreditSpendDayInput = Partial<Table["$inferInsert"]>;
export type TrialCreditSpendDayOutput = Table["$inferSelect"];
export type TrialCreditSpendOfDay = Pick<TrialCreditSpendDayOutput, "network" | "date" | "uusdSpent">;

@singleton()
export class TrialCreditSpendDayRepository extends BaseRepository<Table, TrialCreditSpendDayInput, TrialCreditSpendDayOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("TrialCreditSpendDays") protected readonly table: Table,
    protected readonly txManager: TxService
  ) {
    super(pg, table, txManager, "TrialCreditSpendDay", "TrialCreditSpendDays");
  }

  accessibleBy(...abilityParams: AbilityParams) {
    return new TrialCreditSpendDayRepository(this.pg, this.table, this.txManager).withAbility(...abilityParams) as this;
  }

  async upsert(day: TrialCreditSpendOfDay): Promise<void> {
    await this.cursor
      .insert(this.table)
      .values(day)
      .onConflictDoUpdate({ target: [this.table.network, this.table.date], set: { uusdSpent: sql`excluded.uusd_spent`, updatedAt: sql`now()` } });
  }

  async findLatestDate(network: string): Promise<string | undefined> {
    const [latest] = await this.cursor
      .select({ date: this.table.date })
      .from(this.table)
      .where(eq(this.table.network, network))
      .orderBy(desc(this.table.date))
      .limit(1);

    return latest?.date;
  }

  async findAllOf(network: string): Promise<Pick<TrialCreditSpendDayOutput, "date" | "uusdSpent">[]> {
    return await this.cursor
      .select({ date: this.table.date, uusdSpent: this.table.uusdSpent })
      .from(this.table)
      .where(eq(this.table.network, network))
      .orderBy(asc(this.table.date));
  }
}
