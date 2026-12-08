import { lt } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { TxService } from "@src/core/services";

type Table = ApiPgTables["GithubWebhookDeliveries"];

@singleton()
export class GithubWebhookDeliveryRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("GithubWebhookDeliveries") private readonly table: Table,
    private readonly txManager: TxService
  ) {}

  /** False for a delivery already recorded, which GitHub sends again when it did not see an answer in time. */
  async recordOnce(delivery: { id: string; event: string }): Promise<boolean> {
    const cursor = this.txManager.getPgTx() || this.pg;
    const rows = await cursor.insert(this.table).values(delivery).onConflictDoNothing().returning({ id: this.table.id });

    return rows.length > 0;
  }

  async deleteRecordedBefore(cutoff: Date): Promise<void> {
    const cursor = this.txManager.getPgTx() || this.pg;
    await cursor.delete(this.table).where(lt(this.table.createdAt, cutoff));
  }
}
