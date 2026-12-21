import { and, eq } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { TxService } from "@src/core/services";

type Table = ApiPgTables["YearRecapSends"];

@singleton()
export class YearRecapSendRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("YearRecapSends") private readonly table: Table,
    private readonly txManager: TxService
  ) {}

  get #cursor() {
    return this.txManager.getPgTx() || this.pg;
  }

  /** Answers false when the person's recap for the year was already claimed, so a later job for them sends nothing. */
  async claim(userId: string, year: number, sentAt: Date): Promise<boolean> {
    const claimed = await this.#cursor
      .insert(this.table)
      .values({ userId, year, sentAt })
      .onConflictDoNothing({ target: [this.table.userId, this.table.year] })
      .returning({ userId: this.table.userId });

    return claimed.length > 0;
  }

  async release(userId: string, year: number): Promise<void> {
    await this.#cursor.delete(this.table).where(and(eq(this.table.userId, userId), eq(this.table.year, year)));
  }

  async findSentAt(userId: string, year: number): Promise<Date | undefined> {
    const [send] = await this.#cursor
      .select({ sentAt: this.table.sentAt })
      .from(this.table)
      .where(and(eq(this.table.userId, userId), eq(this.table.year, year)));

    return send?.sentAt;
  }
}
