import { eq, getTableColumns } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { type AbilityParams, BaseRepository } from "@src/core/repositories/base.repository";
import { TxService } from "@src/core/services";

type Table = ApiPgTables["Reservations"];
export type ReservationInput = Table["$inferInsert"];
export type ReservationOutput = Table["$inferSelect"];

@singleton()
export class ReservationRepository extends BaseRepository<Table, ReservationInput, ReservationOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("Reservations") protected readonly table: Table,
    @InjectPgTable("UserWallets") private readonly wallets: ApiPgTables["UserWallets"],
    protected readonly txManager: TxService
  ) {
    super(pg, table, txManager, "Reservation", "Reservations");
  }

  accessibleBy(...abilityParams: AbilityParams) {
    return new ReservationRepository(this.pg, this.table, this.wallets, this.txManager).withAbility(...abilityParams) as this;
  }

  async findByWalletId(walletId: number): Promise<ReservationOutput | undefined> {
    const [reservation] = await this.cursor
      .select(getTableColumns(this.table))
      .from(this.wallets)
      .innerJoin(this.table, eq(this.table.id, this.wallets.reservationId))
      .where(this.whereAccessibleBy(eq(this.wallets.id, walletId)))
      .limit(1);

    return reservation && this.toOutput(reservation);
  }
}
