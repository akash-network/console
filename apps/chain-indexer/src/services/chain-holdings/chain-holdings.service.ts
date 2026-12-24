import { desc, inArray } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, Validators } from "@src/db/schema";
import { accountToOperatorAddress } from "@src/genesis/genesis-address";
import type { AddressHoldings, StakedValidator } from "@src/http-schemas/address-holdings.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import { decodeAccount } from "@src/services/chain-holdings/chain-account";
import type { PagedQuery } from "@src/services/chain-holdings/chain-holdings-query";
import {
  ACCOUNT_ABSENT_CODE,
  ACCOUNT_PATH,
  BALANCES_QUERY,
  decodeRewards,
  DELEGATION_REWARDS_PATH,
  DELEGATIONS_QUERY,
  encodeAccountRequest,
  encodeRewardsRequest,
  SPENDABLE_BALANCES_QUERY,
  UNBONDINGS_QUERY,
  VALIDATOR_ABSENT_CODE
} from "@src/services/chain-holdings/chain-holdings-query";
import { subtractCoins, toTokenHoldings } from "@src/services/chain-holdings/token-holdings";
import { decodeWholeCommission, encodeCommissionRequest, VALIDATOR_COMMISSION_PATH } from "@src/staking/validator-rewards-query";

const BOND_DENOM = "uakt";

/** Nodes behind one address can trail the block the indexer just stored, and asking one for a height it has not reached benches it. */
const BLOCKS_FOR_EVERY_NODE_TO_CATCH_UP = 2;

/** Everything an address holds, asked of a chain node at one indexed height, because rewards and vesting change with every block and are never written to one. */
@singleton()
export class ChainHoldingsService {
  readonly #db: ChainDatabase;
  readonly #rpc: RpcClientPool;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(RpcClientPool) rpc: RpcClientPool) {
    this.#db = db;
    this.#rpc = rpc;
  }

  async read(address: string): Promise<AddressHoldings | null> {
    const block = await this.#findSettledBlock();
    if (!block) {
      return null;
    }

    const { height, datetime } = block;
    const [accountValue, balances, spendable, delegations, unbondings, rewards, commission] = await Promise.all([
      this.#rpc.abciLookup(ACCOUNT_PATH, encodeAccountRequest(address), height, ACCOUNT_ABSENT_CODE),
      this.#readAll(BALANCES_QUERY, address, height),
      this.#readAll(SPENDABLE_BALANCES_QUERY, address, height),
      this.#readAll(DELEGATIONS_QUERY, address, height),
      this.#readAll(UNBONDINGS_QUERY, address, height),
      this.#rpc.abciQuery(DELEGATION_REWARDS_PATH, encodeRewardsRequest(address), height).then(({ value }) => decodeRewards(value)),
      this.#rpc
        .abciLookup(VALIDATOR_COMMISSION_PATH, encodeCommissionRequest(accountToOperatorAddress(address)), height, VALIDATOR_ABSENT_CODE)
        .then(decodeWholeCommission)
    ]);
    const validators = await this.#findValidators([...delegations, ...unbondings].map(({ operatorAddress }) => operatorAddress));

    return {
      height,
      time: datetime.toISOString(),
      account: decodeAccount(accountValue, datetime),
      tokens: toTokenHoldings({
        available: spendable,
        vesting: subtractCoins(balances, spendable),
        delegated: delegations.map(({ balance }) => balance),
        unbonding: unbondings.map(({ balance }) => ({ denom: BOND_DENOM, amount: balance })),
        rewards: [...rewards.values()].flat(),
        commission
      }),
      delegations: delegations
        .map(({ operatorAddress, balance }) => ({
          validator: toStakedValidator(operatorAddress, validators),
          amount: balance.amount,
          rewards: rewards.get(operatorAddress) ?? []
        }))
        .sort((a, b) => Number(BigInt(b.amount) - BigInt(a.amount))),
      unbondings: unbondings
        .sort((a, b) => a.completionTime.getTime() - b.completionTime.getTime())
        .map(({ operatorAddress, creationHeight, completionTime, balance }) => ({
          validator: toStakedValidator(operatorAddress, validators),
          creationHeight,
          completionTime: completionTime.toISOString(),
          amount: balance
        }))
    };
  }

  async #findSettledBlock() {
    const [block] = await this.#db
      .select({ height: Blocks.height, datetime: Blocks.datetime })
      .from(Blocks)
      .orderBy(desc(Blocks.height))
      .offset(BLOCKS_FOR_EVERY_NODE_TO_CATCH_UP)
      .limit(1);
    return block;
  }

  async #readAll<T>(query: PagedQuery<T>, address: string, height: number): Promise<T[]> {
    const items: T[] = [];
    let key: Uint8Array | null = new Uint8Array();

    while (key) {
      const { value } = await this.#rpc.abciQuery(query.path, query.encode(address, key), height);
      const page = query.decode(value);
      items.push(...page.items);
      key = page.nextKey;
    }

    return items;
  }

  async #findValidators(operatorAddresses: string[]): Promise<Map<string, StakedValidator>> {
    if (operatorAddresses.length === 0) {
      return new Map();
    }

    const rows = await this.#db
      .select({ operatorAddress: Validators.operatorAddress, moniker: Validators.moniker, status: Validators.status, jailed: Validators.jailed })
      .from(Validators)
      .where(inArray(Validators.operatorAddress, operatorAddresses));
    return new Map(rows.map(row => [row.operatorAddress, row]));
  }
}

function toStakedValidator(operatorAddress: string, validators: Map<string, StakedValidator>): StakedValidator {
  return validators.get(operatorAddress) ?? { operatorAddress, moniker: null, status: null, jailed: null };
}
