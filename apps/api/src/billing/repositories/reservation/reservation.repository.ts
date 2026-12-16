import { eq, getTableColumns } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { TxService } from "@src/core/services";

export type ReservationOutput = ApiPgTables["Reservations"]["$inferSelect"];

@singleton()
export class ReservationRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("Reservations") private readonly table: ApiPgTables["Reservations"],
    @InjectPgTable("UserWallets") private readonly wallets: ApiPgTables["UserWallets"],
    private readonly txService: TxService
  ) {}

  get #cursor() {
    return this.txService.getPgTx() || this.pg;
  }

  async findById(id: string): Promise<ReservationOutput | undefined> {
    const [reservation] = await this.#cursor.select().from(this.table).where(eq(this.table.id, id)).limit(1);

    return reservation;
  }

  async findByWalletId(walletId: number): Promise<ReservationOutput | undefined> {
    const [reservation] = await this.#cursor
      .select(getTableColumns(this.table))
      .from(this.wallets)
      .innerJoin(this.table, eq(this.table.id, this.wallets.reservationId))
      .where(eq(this.wallets.id, walletId))
      .limit(1);

    return reservation;
  }
}
