import { and, asc, eq, inArray, lt, ne, notExists } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { type AbilityParams, BaseRepository } from "@src/core/repositories/base.repository";
import { TxService } from "@src/core/services";
import { Users } from "@src/user/model-schemas/user/user.schema";

type Table = ApiPgTables["UserSignIns"];
export type UserSignInInput = Table["$inferInsert"];
export type UserSignInOutput = Table["$inferSelect"];

@singleton()
export class UserSignInRepository extends BaseRepository<Table, UserSignInInput, UserSignInOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("UserSignIns") protected readonly table: Table,
    protected readonly txManager: TxService
  ) {
    super(pg, table, txManager, "UserSignIn", "UserSignIns");
  }

  accessibleBy(...abilityParams: AbilityParams) {
    return new UserSignInRepository(this.pg, this.table, this.txManager).withAbility(...abilityParams) as this;
  }

  /** Keeps every sign-in of a suspended or terminated account, since those are the accounts under review. */
  async deleteOfActiveAccountsCreatedBefore(createdBefore: Date, limit: number): Promise<number> {
    const accountUnderReview = this.cursor
      .select({ id: Users.id })
      .from(Users)
      .where(and(eq(Users.id, this.table.userId), ne(Users.accountStatus, "active")));
    const expired = this.cursor
      .select({ id: this.table.id })
      .from(this.table)
      .where(and(lt(this.table.createdAt, createdBefore), notExists(accountUnderReview)))
      .orderBy(asc(this.table.createdAt))
      .limit(limit);
    const deleted = await this.cursor.delete(this.table).where(inArray(this.table.id, expired)).returning({ id: this.table.id });

    return deleted.length;
  }
}
