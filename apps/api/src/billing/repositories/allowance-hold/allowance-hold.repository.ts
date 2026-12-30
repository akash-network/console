import { and, eq, gt, isNull, lte, ne, type SQL, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import type { AllowanceHoldKind } from "@src/billing/model-schemas/allowance-hold/allowance-hold.schema";
import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";

type Table = ApiPgTables["AllowanceHolds"];

const ACQUIRE_LOCK_NAMESPACE = 77_210_022;

/** Never joins the caller's transaction, so other processes see a hold as soon as it is taken or released. */
@singleton()
export class AllowanceHoldRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("AllowanceHolds") private readonly table: Table
  ) {}

  /** Undefined while a grant holds the wallet; deposits never keep one another out, and a grant taken over running deposits only keeps new ones out. */
  async acquire({ walletId, kind, ttlMs }: { walletId: number; kind: AllowanceHoldKind; ttlMs: number }): Promise<string | undefined> {
    return await this.pg.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(${ACQUIRE_LOCK_NAMESPACE}::int, ${walletId}::int)`);

      const [grant] = await tx
        .select({ id: this.table.id })
        .from(this.table)
        .where(and(eq(this.table.walletId, walletId), eq(this.table.kind, "grant"), this.#isActive()))
        .limit(1);

      if (grant) return undefined;

      await tx.delete(this.table).where(and(eq(this.table.walletId, walletId), lte(this.#settledAt(), sql`clock_timestamp() - interval '1 hour'`)));
      const [hold] = await tx
        .insert(this.table)
        .values({ walletId, kind, expiresAt: this.#after(ttlMs) })
        .returning({ id: this.table.id });

      return hold.id;
    });
  }

  async extend(id: string, ttlMs: number): Promise<void> {
    await this.pg
      .update(this.table)
      .set({ expiresAt: this.#after(ttlMs) })
      .where(eq(this.table.id, id));
  }

  async release(id: string): Promise<void> {
    await this.pg
      .update(this.table)
      .set({ releasedAt: sql`clock_timestamp()` })
      .where(eq(this.table.id, id));
  }

  async hasActiveDeposit(walletId: number): Promise<boolean> {
    const [deposit] = await this.pg
      .select({ id: this.table.id })
      .from(this.table)
      .where(and(eq(this.table.walletId, walletId), eq(this.table.kind, "deposit"), this.#isActive()))
      .limit(1);

    return !!deposit;
  }

  /** When the wallet's allowance last stopped changing under a hold other than this one. */
  async findLastSettledAt(walletId: number, { except }: { except: string }): Promise<Date | undefined> {
    const [row] = await this.pg
      .select({ settledAt: sql<Date | null>`max(${this.#settledAt()})`.mapWith(this.table.expiresAt) })
      .from(this.table)
      .where(and(eq(this.table.walletId, walletId), ne(this.table.id, except)));

    return row?.settledAt ?? undefined;
  }

  #isActive(): SQL | undefined {
    return and(isNull(this.table.releasedAt), gt(this.table.expiresAt, sql`clock_timestamp()`));
  }

  #settledAt(): SQL<Date> {
    return sql<Date>`coalesce(${this.table.releasedAt}, ${this.table.expiresAt})`;
  }

  #after(ttlMs: number): SQL {
    return sql`clock_timestamp() + ${ttlMs}::double precision * interval '1 millisecond'`;
  }
}
