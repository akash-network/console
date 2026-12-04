import { inArray, lt, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { signedTransactions } from "@src/model-schemas";
import { FundingControlsDatabase } from "@src/providers/funding-controls-database.provider";

@singleton()
export class SignedTransactionRepository {
  constructor(@inject(FundingControlsDatabase) private readonly database: FundingControlsDatabase) {}

  async record(txHash: string, signerAddress: string): Promise<void> {
    await this.database.orm.insert(signedTransactions).values({ txHash, signerAddress }).onConflictDoNothing();
  }

  async findRecorded(txHashes: readonly string[]): Promise<string[]> {
    const rows = await this.database.orm
      .select({ txHash: signedTransactions.txHash })
      .from(signedTransactions)
      .where(inArray(signedTransactions.txHash, [...txHashes]));

    return rows.map(row => row.txHash);
  }

  /** Measured on the database's clock, the one that stamped the rows, so a pod whose clock drifts forgets nothing early. */
  async deleteSignedBefore(daysAgo: number): Promise<void> {
    await this.database.orm.delete(signedTransactions).where(lt(signedTransactions.signedAt, sql`now() - make_interval(days => ${daysAgo})`));
  }
}
