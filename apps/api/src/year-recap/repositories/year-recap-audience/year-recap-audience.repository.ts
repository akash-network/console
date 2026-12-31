import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { singleton } from "tsyringe";

import { isOnDemandWallet } from "@src/billing/model-schemas/user-wallet/user-wallet.schema";
import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";

export interface RecapBuilderWallet {
  userId: string;
  address: string;
}

@singleton()
export class YearRecapAudienceRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("UserWallets") private readonly wallets: ApiPgTables["UserWallets"],
    @InjectPgTable("Users") private readonly users: ApiPgTables["Users"]
  ) {}

  /** The personal wallets of accounts in good standing, which leaves abuse-locked wallets and suspended or terminated accounts out of the community the recap ranks against. */
  async findBuilderWallets(): Promise<RecapBuilderWallet[]> {
    const wallets = await this.pg
      .select({ userId: this.wallets.userId, address: this.wallets.address })
      .from(this.wallets)
      .innerJoin(this.users, eq(this.users.id, this.wallets.userId))
      .where(and(isOnDemandWallet(this.wallets), isNotNull(this.wallets.address), isNull(this.wallets.abuseLockedAt), eq(this.users.accountStatus, "active")));

    return wallets as RecapBuilderWallet[];
  }

  async findUserIdsByEmails(emails: string[]): Promise<string[]> {
    if (emails.length === 0) return [];

    const users = await this.pg.select({ id: this.users.id }).from(this.users).where(inArray(this.users.email, emails));

    return users.map(user => user.id);
  }
}
