import { and, asc, eq, ne, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { AccountBalances, Accounts, Delegations, UnbondingDelegations, Validators } from "@src/db/schema";
import type { AddressBalance, AddressDelegation, AddressUnbonding } from "@src/http-schemas/address-holdings.schema";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

const STAKED_VALIDATOR_COLUMNS = {
  operatorAddress: Validators.operatorAddress,
  moniker: Validators.moniker,
  status: Validators.status,
  jailed: Validators.jailed
};

/** A delegation's shares are worth the validator's tokens pro rata to its delegator shares, rounded down as the chain rounds them. */
const DELEGATED_AMOUNT = sql<string | null>`floor(${Delegations.shares} * ${Validators.tokens} / NULLIF(${Validators.delegatorShares}, 0))::text`;

/** What an address holds now: its balances off the ledger's running totals, and its stake off the latest staking snapshot. Each is one key range of the address's account id. */
@singleton()
export class AddressHoldingsService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async listBalances(address: string, executor: ChainDatabase | ChainTransaction = this.#db): Promise<AddressBalance[]> {
    return executor
      .select({ denom: AccountBalances.denom, amount: sql<string>`${AccountBalances.amount}::text` })
      .from(AccountBalances)
      .innerJoin(Accounts, eq(Accounts.id, AccountBalances.accountId))
      .where(and(eq(Accounts.address, address), ne(AccountBalances.amount, "0")))
      .orderBy(asc(AccountBalances.denom));
  }

  async listDelegations(address: string, executor: ChainDatabase | ChainTransaction = this.#db): Promise<AddressDelegation[]> {
    const rows = await executor
      .select({
        operatorAddress: Delegations.validatorOperatorAddress,
        validator: STAKED_VALIDATOR_COLUMNS,
        shares: sql<string>`${Delegations.shares}::text`,
        amount: DELEGATED_AMOUNT
      })
      .from(Delegations)
      .innerJoin(Accounts, eq(Accounts.id, Delegations.delegatorAccountId))
      .leftJoin(Validators, eq(Validators.operatorAddress, Delegations.validatorOperatorAddress))
      .where(eq(Accounts.address, address))
      .orderBy(sql`${DELEGATED_AMOUNT}::numeric DESC NULLS LAST`, asc(Delegations.validatorOperatorAddress));

    return rows.map(({ operatorAddress, validator, shares, amount }) => ({ validator: toStakedValidator(operatorAddress, validator), shares, amount }));
  }

  async listUnbondings(address: string, executor: ChainDatabase | ChainTransaction = this.#db): Promise<AddressUnbonding[]> {
    const rows = await executor
      .select({
        operatorAddress: UnbondingDelegations.validatorOperatorAddress,
        validator: STAKED_VALIDATOR_COLUMNS,
        creationHeight: UnbondingDelegations.creationHeight,
        completionTime: UnbondingDelegations.completionTime,
        initialBalance: sql<string>`${UnbondingDelegations.initialBalance}::text`,
        balance: sql<string>`${UnbondingDelegations.balance}::text`
      })
      .from(UnbondingDelegations)
      .innerJoin(Accounts, eq(Accounts.id, UnbondingDelegations.delegatorAccountId))
      .leftJoin(Validators, eq(Validators.operatorAddress, UnbondingDelegations.validatorOperatorAddress))
      .where(eq(Accounts.address, address))
      .orderBy(asc(UnbondingDelegations.completionTime), asc(UnbondingDelegations.validatorOperatorAddress), asc(UnbondingDelegations.creationHeight));

    return rows.map(({ operatorAddress, validator, completionTime, ...entry }) => ({
      validator: toStakedValidator(operatorAddress, validator),
      ...entry,
      completionTime: completionTime.toISOString()
    }));
  }
}

type StakedValidatorRow = { operatorAddress: string; moniker: string | null; status: AddressDelegation["validator"]["status"]; jailed: boolean } | null;

function toStakedValidator(operatorAddress: string, validator: StakedValidatorRow): AddressDelegation["validator"] {
  return { operatorAddress, moniker: validator?.moniker ?? null, status: validator?.status ?? null, jailed: validator?.jailed ?? null };
}
