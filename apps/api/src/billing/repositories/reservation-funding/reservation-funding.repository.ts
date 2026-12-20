import { and, desc, eq } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";

type Table = ApiPgTables["ReservationFundings"];

export type ReservationFundingInput = Table["$inferInsert"];
export type ReservationFundingOutput = Table["$inferSelect"];

/** Never joins the caller's transaction, so what it records about a grant on chain survives a rollback around it. */
@singleton()
export class ReservationFundingRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("ReservationFundings") private readonly table: Table
  ) {}

  async findByInvoiceId(stripeInvoiceId: string): Promise<ReservationFundingOutput | undefined> {
    const [funding] = await this.pg.select().from(this.table).where(eq(this.table.stripeInvoiceId, stripeInvoiceId));

    return funding;
  }

  async listByReservationId(reservationId: string): Promise<ReservationFundingOutput[]> {
    return await this.pg.select().from(this.table).where(eq(this.table.reservationId, reservationId)).orderBy(desc(this.table.createdAt));
  }

  /** Returns undefined when another request already holds the invoice, which the unique invoice id decides. */
  async createPending(
    input: Pick<ReservationFundingInput, "reservationId" | "stripeInvoiceId" | "address" | "amountCents" | "fundedBy">
  ): Promise<ReservationFundingOutput | undefined> {
    const [funding] = await this.pg
      .insert(this.table)
      .values({ ...input, status: "pending" })
      .onConflictDoNothing({ target: this.table.stripeInvoiceId })
      .returning();

    return funding;
  }

  async markLanded(id: string, txHash: string | null | undefined): Promise<ReservationFundingOutput> {
    const [funding] = await this.pg
      .update(this.table)
      .set({ status: "landed", ...(txHash && { txHash }) })
      .where(eq(this.table.id, id))
      .returning();

    return funding;
  }

  async attachTxHash(id: string, txHash: string): Promise<void> {
    await this.pg.update(this.table).set({ txHash }).where(eq(this.table.id, id));
  }

  async deletePending(id: string): Promise<void> {
    await this.pg.delete(this.table).where(and(eq(this.table.id, id), eq(this.table.status, "pending")));
  }
}
