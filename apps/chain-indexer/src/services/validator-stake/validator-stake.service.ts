import type { SQL } from "drizzle-orm";
import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, Delegations, StakeChanges, Transactions, Validators } from "@src/db/schema";
import { accountToOperatorAddress } from "@src/genesis/genesis-address";
import type {
  ListValidatorDelegatorsQuery,
  ListValidatorStakeChangesQuery,
  ValidatorDelegators,
  ValidatorReference,
  ValidatorStakeChanges,
  ValidatorStakeFlows
} from "@src/http-schemas/validator-stake.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";
import { toStakeFlows } from "@src/services/validator-stake/stake-flows";

const MILLISECONDS_PER_DAY = 86_400_000;

/** Written as a literal rather than a parameter, so the planner can match it to the partial index over the rarer types. */
const IS_NOT_DELEGATE = sql`${StakeChanges.type} <> 'delegate'`;

const FILTER_CONDITIONS: Record<NonNullable<ListValidatorStakeChangesQuery["type"]>, SQL | undefined> = {
  delegate: eq(StakeChanges.type, "delegate"),
  undelegate: and(IS_NOT_DELEGATE, inArray(StakeChanges.type, ["undelegate", "cancel_undelegation"])),
  redelegate: and(IS_NOT_DELEGATE, inArray(StakeChanges.type, ["redelegate_in", "redelegate_out"]))
};

const OtherAccounts = alias(Accounts, "other_accounts");

const OTHER_VALIDATOR_COLUMNS = { otherAccountAddress: OtherAccounts.address, otherMoniker: Validators.moniker, otherAvatarUrl: Validators.keybaseAvatarUrl };

/** Who stakes with a validator as of the latest staking snapshot, and how that stake came, left and moved. Every read is one key range of the validator; null means no validator has the address. */
@singleton()
export class ValidatorStakeService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async listDelegators(operatorAddress: string, { limit, before }: ListValidatorDelegatorsQuery): Promise<ValidatorDelegators | null> {
    if (!(await this.#findValidator(operatorAddress))) return null;

    const [shares, accountId] = before?.split("-") ?? [];
    const rows = await this.#db
      .select({
        accountId: Delegations.delegatorAccountId,
        address: Accounts.address,
        shares: Delegations.shares,
        amount: sql<string | null>`floor(${Delegations.shares} * ${Validators.tokens} / NULLIF(${Validators.delegatorShares}, 0))::text`,
        share: sql<number | null>`(${Delegations.shares} / NULLIF(${Validators.delegatorShares}, 0))::float8`
      })
      .from(Delegations)
      .innerJoin(Accounts, eq(Accounts.id, Delegations.delegatorAccountId))
      .innerJoin(Validators, eq(Validators.operatorAddress, Delegations.validatorOperatorAddress))
      .where(
        and(
          eq(Delegations.validatorOperatorAddress, operatorAddress),
          before === undefined ? undefined : sql`(${Delegations.shares}, ${Delegations.delegatorAccountId}) < (${shares}::numeric, ${accountId}::integer)`
        )
      )
      .orderBy(desc(Delegations.shares), desc(Delegations.delegatorAccountId))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      delegators: page.map(({ address, amount, share }) => ({ address, amount, share })),
      nextCursor: rows.length > limit ? `${last.shares}-${last.accountId}` : null
    };
  }

  async listChanges(operatorAddress: string, { type, limit, before }: ListValidatorStakeChangesQuery): Promise<ValidatorStakeChanges | null> {
    const validator = await this.#findValidator(operatorAddress);
    if (!validator) return null;
    if (validator.accountId === null) return { changes: [], nextCursor: null };

    const cursor = before?.split("-").map(Number);
    const newest = this.#db
      .select()
      .from(StakeChanges)
      .where(
        and(
          eq(StakeChanges.validatorAccountId, validator.accountId),
          type && FILTER_CONDITIONS[type],
          cursor && sql`(${StakeChanges.height}, ${StakeChanges.ordinal}) < (${cursor[0]}, ${cursor[1]})`
        )
      )
      .orderBy(desc(StakeChanges.height), desc(StakeChanges.ordinal))
      .limit(limit + 1)
      .as("newest_changes");
    const rows = await this.#db
      .select({
        type: newest.type,
        delegator: Accounts.address,
        amount: newest.amount,
        height: newest.height,
        ordinal: newest.ordinal,
        datetime: Blocks.datetime,
        txHash: Transactions.hash,
        ...OTHER_VALIDATOR_COLUMNS
      })
      .from(newest)
      .innerJoin(Accounts, eq(Accounts.id, newest.delegatorAccountId))
      .innerJoin(Blocks, eq(Blocks.height, newest.height))
      .innerJoin(Transactions, and(eq(Transactions.height, newest.height), eq(Transactions.index, newest.txIndex)))
      .leftJoin(OtherAccounts, eq(OtherAccounts.id, newest.otherValidatorAccountId))
      .leftJoin(Validators, eq(Validators.accountAddress, OtherAccounts.address))
      .orderBy(desc(newest.height), desc(newest.ordinal));
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      changes: page.map(row => ({
        type: row.type,
        delegator: row.delegator,
        amount: row.amount,
        otherValidator: toOtherValidator(row),
        height: row.height,
        datetime: row.datetime.toISOString(),
        txHash: toHex(row.txHash)
      })),
      nextCursor: rows.length > limit ? `${last.height}-${last.ordinal}` : null
    };
  }

  async listFlows(operatorAddress: string, days: number): Promise<ValidatorStakeFlows | null> {
    const validator = await this.#findValidator(operatorAddress);
    if (!validator) return null;

    const fromHeight = await this.#findFirstHeightSince(new Date(Date.now() - days * MILLISECONDS_PER_DAY));
    if (validator.accountId === null || fromHeight === undefined) return toStakeFlows([]);

    const totals = this.#db
      .select({
        type: StakeChanges.type,
        otherValidatorAccountId: StakeChanges.otherValidatorAccountId,
        amount: sql<string>`sum(${StakeChanges.amount})`.as("total_amount")
      })
      .from(StakeChanges)
      .where(and(eq(StakeChanges.validatorAccountId, validator.accountId), gte(StakeChanges.height, fromHeight)))
      .groupBy(StakeChanges.type, StakeChanges.otherValidatorAccountId)
      .as("totals");
    const rows = await this.#db
      .select({ type: totals.type, amount: totals.amount, ...OTHER_VALIDATOR_COLUMNS })
      .from(totals)
      .leftJoin(OtherAccounts, eq(OtherAccounts.id, totals.otherValidatorAccountId))
      .leftJoin(Validators, eq(Validators.accountAddress, OtherAccounts.address));

    return toStakeFlows(rows.map(row => ({ type: row.type, amount: row.amount, otherValidator: toOtherValidator(row) })));
  }

  /** Read on its own, like the first height below, so the planner sees both values and picks the index range instead of scanning the table. */
  async #findValidator(operatorAddress: string): Promise<{ accountId: number | null } | undefined> {
    const [validator] = await this.#db
      .select({ accountId: Accounts.id })
      .from(Validators)
      .leftJoin(Accounts, eq(Accounts.address, Validators.accountAddress))
      .where(eq(Validators.operatorAddress, operatorAddress));
    return validator;
  }

  async #findFirstHeightSince(time: Date): Promise<number | undefined> {
    const [block] = await this.#db.select({ height: Blocks.height }).from(Blocks).where(gte(Blocks.datetime, time)).orderBy(asc(Blocks.datetime)).limit(1);
    return block?.height;
  }
}

function toOtherValidator(row: { otherAccountAddress: string | null; otherMoniker: string | null; otherAvatarUrl: string | null }): ValidatorReference | null {
  if (row.otherAccountAddress === null) return null;

  return { operatorAddress: accountToOperatorAddress(row.otherAccountAddress), moniker: row.otherMoniker, avatarUrl: row.otherAvatarUrl };
}
