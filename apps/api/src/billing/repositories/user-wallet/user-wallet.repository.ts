import { Trace } from "@akashnetwork/instrumentation";
import subDays from "date-fns/subDays";
import { and, asc, count, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, notExists, notInArray, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm/sql/sql";
import { singleton } from "tsyringe";

import { isOnDemandWallet, StripeTransactions } from "@src/billing/model-schemas";
import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { OrgScopedRepository } from "@src/core/repositories/org-scoped.repository";
import { TxService } from "@src/core/services";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { Organizations } from "@src/organization/model-schemas/organization/organization.schema";
import { Users } from "@src/user/model-schemas";
import { DELETED_TRIAL_ACCOUNT_LOCK_REASON } from "@src/workload-abuse/lib/abuse-lock-reason/abuse-lock-reason";
import { isEmailWithinDomain } from "@src/workload-abuse/lib/email-domain/email-domain-sql";

export type DbCreateUserWalletInput = ApiPgTables["UserWallets"]["$inferInsert"];
export type DbUserWalletInput = Partial<DbCreateUserWalletInput>;
export type UserWalletInput = Partial<
  Omit<DbUserWalletInput, "deploymentAllowance" | "feeAllowance"> & {
    deploymentAllowance: number;
    feeAllowance: number;
  }
>;
export type DbUserWalletOutput = ApiPgTables["UserWallets"]["$inferSelect"];
export type UserWalletOutput = Omit<DbUserWalletOutput, "feeAllowance" | "deploymentAllowance"> & {
  creditAmount: number;
  deploymentAllowance: number;
  feeAllowance: number;
};

export type WalletInitialized = Omit<UserWalletOutput, "address"> & { address: string };

export function isWalletInitialized(wallet: UserWalletOutput): wallet is WalletInitialized {
  return !!wallet.address;
}

/** A wallet that still belongs to a user, which every trial wallet does until its user is deleted. */
export type PersonalWallet = WalletInitialized & { userId: string };

export function isPersonalWallet(wallet: WalletInitialized): wallet is PersonalWallet {
  return wallet.userId !== null;
}

function personalOrganizationIdOf(userId: string) {
  return sql`(select ${Organizations.id} from ${Organizations} where ${Organizations.createdByUserId} = ${userId} and ${Organizations.type} = 'personal')`;
}

/** All a sweep needs to close a deployment on a wallet's behalf: the address it owns on chain, the index the signer derives it from and what its deployments are filed under. */
export interface ManagedWalletRef {
  id: UserWalletOutput["id"];
  address: string;
  userId: UserWalletOutput["userId"];
  organizationId: UserWalletOutput["organizationId"];
}

export interface TrialWindow {
  trialEndsAt: Date | null;
  trialDurationDays: number | null;
}

export interface UserWalletPublicOutput {
  id: UserWalletOutput["id"];
  userId: string;
  address: WalletInitialized["address"];
  creditAmount: UserWalletOutput["creditAmount"];
  isTrialing: boolean;
  isTrialRefused: boolean;
  trialEndsAt: Date | null;
  trialDurationDays: number | null;
  createdAt: UserWalletOutput["createdAt"];
}

@singleton()
export class UserWalletRepository extends OrgScopedRepository<ApiPgTables["UserWallets"], UserWalletInput, UserWalletOutput> {
  #includesReservationWallets = false;

  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("UserWallets") protected readonly table: ApiPgTables["UserWallets"],
    protected readonly txManager: TxService,
    protected readonly executionContextService: ExecutionContextService
  ) {
    super(pg, table, txManager, executionContextService, "UserWallet", "UserWallets");
  }

  protected newInstance() {
    const repository = new UserWalletRepository(this.pg, this.table, this.txManager, this.executionContextService) as this;
    repository.#includesReservationWallets = this.#includesReservationWallets;

    return repository;
  }

  /** Reservation wallets are invisible to every query unless asked for here, so no on-demand lookup or sweep can pick one up by accident. */
  withReservationWallets(): this {
    const repository = this.copy();
    repository.#includesReservationWallets = true;

    return repository;
  }

  protected whereAccessibleBy(where: SQL | undefined): SQL | undefined {
    return super.whereAccessibleBy(this.#includesReservationWallets ? where : and(where, isOnDemandWallet(this.table)));
  }

  /** The user's own wallet whichever organization is active, filed into the user's personal organization when it is created. */
  async getOrCreate(input: { userId: string }): Promise<{ wallet: UserWalletOutput; isNew: boolean }> {
    const repository = this.unscoped("wallet-provisioning");
    const foundWallet = await repository.findOneByUserId(input.userId);
    if (foundWallet) return { wallet: foundWallet, isNew: false };

    this.ability?.throwUnlessCanExecute({ userId: input.userId });
    const [newWallet] = await this.cursor
      .insert(this.table)
      .values({ userId: input.userId, createdByUserId: input.userId, organizationId: personalOrganizationIdOf(input.userId) })
      .onConflictDoNothing()
      .returning();

    if (newWallet) {
      return {
        wallet: this.toOutput(newWallet),
        isNew: true
      };
    }

    const wallet = await repository.findOneByUserId(input.userId);
    return { wallet: this.requireWrittenRow(wallet), isNew: false };
  }

  /**
   * A team organization's wallet belongs to no user and never trials; the organization's partial unique index decides who creates it.
   * The conflict names no index so the insert keeps working when that index's predicate changes, as it does once a team can hold reservation wallets.
   */
  async getOrCreateForOrganization(input: { organizationId: string; createdByUserId: string | null }): Promise<{ wallet: UserWalletOutput; isNew: boolean }> {
    const repository = this.unscoped("wallet-provisioning");
    const foundWallet = await repository.findOneByOrganizationId(input.organizationId);
    if (foundWallet) return { wallet: foundWallet, isNew: false };

    const [newWallet] = await this.cursor
      .insert(this.table)
      .values({ userId: null, organizationId: input.organizationId, createdByUserId: input.createdByUserId, isTrialing: false })
      .onConflictDoNothing()
      .returning();

    if (newWallet) {
      return { wallet: this.toOutput(newWallet), isNew: true };
    }

    const wallet = await repository.findOneByOrganizationId(input.organizationId);
    return { wallet: this.requireWrittenRow(wallet), isNew: false };
  }

  async create(input: Pick<DbCreateUserWalletInput, "userId" | "address">) {
    const value = await this.attributeToOrganization({
      userId: input.userId,
      address: input.address
    });

    this.ability?.throwUnlessCanExecute(value);
    const [item] = await this.cursor.insert(this.table).values(value).returning();

    return this.toOutput(item);
  }

  /** Atomically stamps `activatedAt` if unset (no-op returning undefined once activated); the wallet a payment activates never started a trial, so ending its trial here records no trial end. */
  async claimActivation(id: UserWalletOutput["id"], { endTrial }: { endTrial: boolean }): Promise<UserWalletOutput | undefined> {
    const activatedAt = new Date();
    const [claimed] = await this.cursor
      .update(this.table)
      .set(endTrial ? { activatedAt, isTrialing: false } : { activatedAt })
      .where(this.whereAccessibleBy(and(eq(this.table.id, id), isNull(this.table.activatedAt))))
      .returning();

    if (!claimed) return undefined;

    return this.toOutput(claimed);
  }

  /** Re-checks both windows in SQL so a concurrent check that read the credits low still wins by clearing `creditsSufficientSince`. */
  async clearCreditsLowNotifiedIfRecoveryConfirmed(
    id: UserWalletOutput["id"],
    { confirmWindowMinutes, resendCooldownHours }: { confirmWindowMinutes: number; resendCooldownHours: number }
  ): Promise<boolean> {
    const [cleared] = await this.cursor
      .update(this.table)
      .set({ creditsLowNotifiedAt: null, creditsSufficientSince: null, creditsLowSince: null })
      .where(
        this.whereAccessibleBy(
          and(
            eq(this.table.id, id),
            isNotNull(this.table.creditsLowNotifiedAt),
            lte(this.table.creditsLowNotifiedAt, sql`now() - ${resendCooldownHours}::double precision * interval '1 hour'`),
            isNotNull(this.table.creditsSufficientSince),
            lte(this.table.creditsSufficientSince, sql`now() - ${confirmWindowMinutes}::double precision * interval '1 minute'`)
          )
        )
      )
      .returning({ id: this.table.id });

    return !!cleared;
  }

  /** Re-reads the window in SQL so a concurrent check that already cleared `creditsLowSince` still wins. */
  async isCreditsLowConfirmed(id: UserWalletOutput["id"], confirmWindowMinutes: number): Promise<boolean> {
    const [confirmed] = await this.cursor
      .select({ id: this.table.id })
      .from(this.table)
      .where(
        this.whereAccessibleBy(
          and(
            eq(this.table.id, id),
            isNull(this.table.creditsLowNotifiedAt),
            isNotNull(this.table.creditsLowSince),
            lte(this.table.creditsLowSince, sql`now() - ${confirmWindowMinutes}::double precision * interval '1 minute'`)
          )
        )
      );

    return !!confirmed;
  }

  async findDrainingWallets(thresholds: { fee: number; trialExpirationDays: number }) {
    return this.toOutputList(
      await this.cursor.query.UserWallets.findMany({
        where: this.whereAccessibleBy(
          and(this.#whereEligibleForFeeRefill(thresholds.trialExpirationDays), lte(this.table.feeAllowance, thresholds.fee.toString()))
        )
      })
    );
  }

  async isEligibleForFeeRefill(id: UserWalletOutput["id"], { trialExpirationDays }: { trialExpirationDays: number }): Promise<boolean> {
    const [eligible] = await this.cursor
      .select({ id: this.table.id })
      .from(this.table)
      .where(this.whereAccessibleBy(and(eq(this.table.id, id), this.#whereEligibleForFeeRefill(trialExpirationDays))));

    return !!eligible;
  }

  /** A terminated user's wallet is left out, so the fee grant a termination revoked is not granted back. */
  #whereEligibleForFeeRefill(trialExpirationDays: number) {
    const trialWindowStart = subDays(new Date(), trialExpirationDays);

    return and(
      isNotNull(this.table.activatedAt),
      isNull(this.table.abuseLockedAt),
      or(and(eq(this.table.isTrialing, true), gt(this.table.activatedAt, trialWindowStart)), eq(this.table.isTrialing, false)),
      or(isNotNull(this.table.userId), isNotNull(this.table.organizationId)),
      or(
        isNull(this.table.userId),
        notInArray(this.table.userId, this.cursor.select({ id: Users.id }).from(Users).where(eq(Users.accountStatus, "terminated")))
      )
    );
  }

  /**
   * Trial wallets on a domain or any of its subdomains that are still worth wiping. The paid check is redundant while a domain is
   * auto-blocked — the guardrail already proved nobody paid — but keeps the sweep correct when it runs
   * for a domain an operator blocked by hand. The limit bounds the damage of a match that is too broad.
   */
  async findLockableTrialWalletsByEmailDomain(
    domain: string,
    options: { excludeWalletId?: number; limit: number }
  ): Promise<Array<{ walletId: number; userId: string }>> {
    return await this.cursor
      .select({ walletId: this.table.id, userId: Users.id })
      .from(this.table)
      .innerJoin(Users, eq(Users.id, this.table.userId))
      .where(
        this.unscoped("email-domain-account-checks").whereAccessibleBy(
          and(
            isEmailWithinDomain(Users.email, domain),
            eq(this.table.isTrialing, true),
            isNull(this.table.abuseLockedAt),
            options.excludeWalletId === undefined ? undefined : ne(this.table.id, options.excludeWalletId),
            notExists(
              this.cursor
                .select({ id: StripeTransactions.id })
                .from(StripeTransactions)
                .where(
                  and(
                    eq(StripeTransactions.userId, Users.id),
                    eq(StripeTransactions.type, "payment_intent"),
                    inArray(StripeTransactions.status, ["succeeded", "refunded"])
                  )
                )
            )
          )
        )
      )
      .limit(options.limit);
  }

  /** One write, so a wallet is never left with zeroed allowances but no lock or the other way round. */
  async lockForAbuse(id: UserWalletOutput["id"], reason: string): Promise<void> {
    const lockedAt = new Date();

    await this.cursor
      .update(this.table)
      .set({
        deploymentAllowance: "0",
        feeAllowance: "0",
        isTrialing: false,
        trialEndedAt: sql`CASE WHEN ${this.table.isTrialing} AND ${this.table.activatedAt} IS NOT NULL THEN ${lockedAt.toISOString()}::timestamptz ELSE ${this.table.trialEndedAt} END`,
        abuseLockedAt: lockedAt,
        abuseLockedReason: reason,
        updatedAt: sql`now()`
      })
      .where(this.whereAccessibleBy(eq(this.table.id, id)));
  }

  /** A wallet keeps no record of a trial once it is paid for, so a trial that converted before the count reads like a wallet that never had one and is left out. */
  async countTrialsStartedBetween(from: Date, to: Date): Promise<number> {
    const [{ trialsStarted }] = await this.cursor
      .select({ trialsStarted: count() })
      .from(this.table)
      .where(
        and(
          isOnDemandWallet(this.table),
          gte(this.table.activatedAt, from),
          lt(this.table.activatedAt, to),
          or(eq(this.table.isTrialing, true), gt(this.table.abuseLockedAt, this.table.activatedAt))
        )
      );

    return trialsStarted;
  }

  /** Activated as well as locked, so a payment settles on it and lifts the lock just as it does for a wallet locked during its trial. */
  async activateLockedForAbuse(id: UserWalletOutput["id"], reason: string): Promise<UserWalletOutput> {
    const now = new Date();

    return await this.updateById(
      id,
      { deploymentAllowance: 0, feeAllowance: 0, isTrialing: false, activatedAt: now, abuseLockedAt: now, abuseLockedReason: reason },
      { returning: true }
    );
  }

  /** Re-checks the lock in SQL so a lock applied after the payer read the wallet is still cleared by that payment. */
  async clearAbuseLock(id: UserWalletOutput["id"]): Promise<boolean> {
    const [cleared] = await this.cursor
      .update(this.table)
      .set({ abuseLockedAt: null, abuseLockedReason: null })
      .where(this.whereAccessibleBy(and(eq(this.table.id, id), isNotNull(this.table.abuseLockedAt))))
      .returning({ id: this.table.id });

    return !!cleared;
  }

  @Trace()
  async findOneByUserId(userId: UserWalletOutput["userId"]) {
    if (!userId) return undefined;

    const userWallet = await this.cursor.query.UserWallets.findFirst({ where: this.whereAccessibleBy(eq(this.table.userId, userId)) });
    if (!userWallet) return undefined;

    return this.toOutput(userWallet);
  }

  async findOneByOrganizationId(organizationId: string) {
    const wallet = await this.cursor.query.UserWallets.findFirst({ where: this.whereAccessibleBy(eq(this.table.organizationId, organizationId)) });
    if (!wallet) return undefined;

    return this.toOutput(wallet);
  }

  /** The wallet a user acts through: the active organization's, only for the user the request is authenticated as, and the user's own otherwise. */
  @Trace()
  async findOneUsedBy(userId: string) {
    const reservation = this.#requestedReservation();
    if (reservation) return await this.#findReservationWalletUsedBy(userId, reservation.walletId);

    const organizationId = this.scopedOrganizationId;

    if (!organizationId) return await this.findOneByUserId(userId);
    if (this.executionContextService.get("CURRENT_USER")?.id !== userId) return undefined;

    return await this.findOneByOrganizationId(organizationId);
  }

  /** The reservation's wallet when the request deploys on a reservation, which the reservations flag and the caller's team already cleared. */
  async findReservationWalletInRequest(): Promise<UserWalletOutput | undefined> {
    const reservation = this.#requestedReservation();
    if (!reservation) return undefined;

    return await this.withReservationWallets().findById(reservation.walletId);
  }

  async #findReservationWalletUsedBy(userId: string, walletId: number): Promise<UserWalletOutput | undefined> {
    if (this.executionContextService.get("CURRENT_USER")?.id !== userId) return undefined;

    return await this.withReservationWallets().findById(walletId);
  }

  /** Set only when the reservations flag is on and the request named a reservation of its own team, within its term. */
  #requestedReservation() {
    return this.executionContextService.hasContext() ? this.executionContextService.get("RESERVATION_CONTEXT") : undefined;
  }

  /** Keeps the wallet row, and with it the derivation index of its address, when the organization it was filed into is deleted. */
  async detachFromOrganization(id: UserWalletOutput["id"]): Promise<void> {
    await this.cursor
      .update(this.table)
      .set({ organizationId: null })
      .where(this.whereAccessibleBy(eq(this.table.id, id)));
  }

  async findOneByReservationId(reservationId: string) {
    const wallet = await this.cursor.query.UserWallets.findFirst({
      where: this.withReservationWallets().whereAccessibleBy(eq(this.table.reservationId, reservationId))
    });
    if (!wallet) return undefined;

    return this.toOutput(wallet);
  }

  /** A reservation's wallet never trials and belongs to no user; the unique reservation id decides who creates it. */
  async getOrCreateForReservation(input: { reservationId: string; organizationId: string }): Promise<{ wallet: UserWalletOutput; isNew: boolean }> {
    const repository = this.unscoped("wallet-provisioning");
    const foundWallet = await repository.findOneByReservationId(input.reservationId);
    if (foundWallet) return { wallet: foundWallet, isNew: false };

    const [newWallet] = await this.cursor
      .insert(this.table)
      .values({ userId: null, organizationId: input.organizationId, reservationId: input.reservationId, createdByUserId: null, isTrialing: false })
      .onConflictDoNothing({ target: [this.table.reservationId] })
      .returning();

    if (newWallet) {
      return { wallet: this.toOutput(newWallet), isNew: true };
    }

    const wallet = await repository.findOneByReservationId(input.reservationId);
    return { wallet: this.requireWrittenRow(wallet), isNew: false };
  }

  async findOneByAddress(address: string) {
    const userWallet = await this.cursor.query.UserWallets.findFirst({ where: this.whereAccessibleBy(eq(this.table.address, address)) });
    if (!userWallet) return undefined;

    return this.toOutput(userWallet);
  }

  async findByAddresses(addresses: string[]) {
    if (addresses.length === 0) return [];

    return this.toOutputList(await this.cursor.query.UserWallets.findMany({ where: this.whereAccessibleBy(inArray(this.table.address, addresses)) }));
  }

  /** Keyset-paged on the primary key and projected to what a close needs, because a sweep reads every managed wallet to find the few that own an orphan. */
  async *findManagedIteratively({ batchSize }: { batchSize: number }): AsyncGenerator<ManagedWalletRef[]> {
    let cursor: number | undefined;

    while (true) {
      const batch = await this.cursor
        .select({ id: this.table.id, address: this.table.address, userId: this.table.userId, organizationId: this.table.organizationId })
        .from(this.table)
        .where(this.whereAccessibleBy(and(isNotNull(this.table.address), ...(cursor === undefined ? [] : [gt(this.table.id, cursor)]))))
        .orderBy(asc(this.table.id))
        .limit(batchSize);

      if (!batch.length) return;

      yield batch as ManagedWalletRef[];

      if (batch.length < batchSize) return;
      cursor = batch[batch.length - 1].id;
    }
  }

  async findFirst() {
    return this.findOneBy();
  }

  async findByUserId(userId: UserWalletOutput["userId"] | UserWalletOutput["userId"][]) {
    const where = Array.isArray(userId) ? inArray(this.table.userId, userId as string[]) : eq(this.table.userId, userId as string);
    return this.toOutputList(await this.cursor.query.UserWallets.findMany({ where: this.whereAccessibleBy(where) }));
  }

  /** Users who paid for their own wallet; a team that paid counts in {@link payingTeamCount} instead, never once per member. */
  async payingUserCount() {
    const [{ count: payingUserCount }] = await this.cursor
      .select({ count: count() })
      .from(this.table)
      .where(this.unscoped("platform-statistics").whereAccessibleBy(and(eq(this.table.isTrialing, false), isNotNull(this.table.userId))));
    return payingUserCount;
  }

  async payingTeamCount() {
    const [{ count: payingTeamCount }] = await this.cursor
      .select({ count: count() })
      .from(this.table)
      .where(this.unscoped("platform-statistics").whereAccessibleBy(and(isNull(this.table.userId), isNotNull(this.table.activatedAt))));
    return payingTeamCount;
  }

  protected toOutput(dbOutput: DbUserWalletOutput): UserWalletOutput {
    const deploymentAllowance = dbOutput?.deploymentAllowance && parseFloat(dbOutput.deploymentAllowance);

    return {
      ...dbOutput,
      creditAmount: deploymentAllowance || 0,
      deploymentAllowance: deploymentAllowance || 0,
      feeAllowance: parseFloat(dbOutput.feeAllowance)
    };
  }

  protected toInput({ deploymentAllowance, feeAllowance, ...input }: UserWalletInput): DbUserWalletInput {
    const dbInput: DbUserWalletInput = input;

    if (deploymentAllowance !== undefined) {
      dbInput.deploymentAllowance = deploymentAllowance.toString();
    }

    if (feeAllowance !== undefined) {
      dbInput.feeAllowance = feeAllowance.toString();
    }

    return dbInput;
  }

  toPublic(output: WalletInitialized & { userId: string }, trialWindow: TrialWindow = { trialEndsAt: null, trialDurationDays: null }): UserWalletPublicOutput {
    return {
      id: output.id,
      userId: output.userId,
      address: output.address,
      creditAmount: output.creditAmount,
      isTrialing: !!output.isTrialing,
      isTrialRefused: output.abuseLockedReason === DELETED_TRIAL_ACCOUNT_LOCK_REASON,
      trialEndsAt: trialWindow.trialEndsAt,
      trialDurationDays: trialWindow.trialDurationDays,
      createdAt: output.createdAt
    };
  }
}
