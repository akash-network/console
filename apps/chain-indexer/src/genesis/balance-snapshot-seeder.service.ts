import sortBy from "lodash/sortBy";
import { inject, singleton } from "tsyringe";

import { AccountSeeder } from "@src/genesis/account-seeder.service";
import type { BalanceSnapshot } from "@src/genesis/balance-snapshot";
import type { ParsedBalance, ParsedGenesis } from "@src/genesis/genesis-schema";
import { requireAccountId } from "@src/pipeline/balance/account-interner.service";
import { BalanceWriter } from "@src/pipeline/balance/balance-writer.service";
import { UNTRACKED_ACCOUNT_ADDRESSES } from "@src/pipeline/balance/module-address-registry";
import type { ChainTransaction } from "@src/providers/db.provider";

interface Movement {
  address: string;
  denom: string;
  delta: bigint;
}

@singleton()
export class BalanceSnapshotSeeder {
  readonly #accountSeeder: AccountSeeder;
  readonly #balanceWriter: BalanceWriter;

  constructor(@inject(AccountSeeder) accountSeeder: AccountSeeder, @inject(BalanceWriter) balanceWriter: BalanceWriter) {
    this.#accountSeeder = accountSeeder;
    this.#balanceWriter = balanceWriter;
  }

  /** Runs after the genesis balances are seeded: each holding gets one ledger entry at the snapshot height that moves it from its genesis amount to the chain's, the net of every movement the chain emitted no coin event for. */
  async seed(tx: ChainTransaction, genesis: ParsedGenesis, snapshot: BalanceSnapshot): Promise<void> {
    const movements = netMovementsBetween(genesis.balances, snapshot.balances);

    const accountIds = await this.#accountSeeder.internAddresses(
      tx,
      movements.map(movement => movement.address)
    );

    await this.#balanceWriter.write(
      tx,
      movements.map((movement, eventIndex) => ({
        accountId: requireAccountId(accountIds, movement.address),
        counterpartyAccountId: null,
        denom: movement.denom,
        delta: movement.delta,
        reason: "unrecorded_history" as const,
        height: snapshot.height,
        txIndex: null,
        eventIndex
      }))
    );
  }
}

function netMovementsBetween(genesisBalances: ParsedBalance[], chainBalances: ParsedBalance[]): Movement[] {
  const movementByHolding = new Map<string, Movement>();
  const add = (balances: ParsedBalance[], sign: bigint) => {
    for (const balance of balances.filter(({ address }) => !UNTRACKED_ACCOUNT_ADDRESSES.has(address))) {
      for (const coin of balance.coins) {
        const holding = `${balance.address}/${coin.denom}`;
        const movement = movementByHolding.get(holding) ?? { address: balance.address, denom: coin.denom, delta: 0n };
        movement.delta += sign * BigInt(coin.amount);
        movementByHolding.set(holding, movement);
      }
    }
  };
  add(chainBalances, 1n);
  add(genesisBalances, -1n);

  return sortBy(
    [...movementByHolding.values()].filter(movement => movement.delta !== 0n),
    movement => movement.address,
    movement => movement.denom
  );
}
