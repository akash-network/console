import { sql } from "drizzle-orm";
import chunk from "lodash/chunk";
import { inject, singleton } from "tsyringe";

import { INSERT_CHUNK_SIZE } from "@src/db/insert-chunk-size";
import { insertChunked } from "@src/db/insert-chunked";
import type { FeeCoin } from "@src/db/schema";
import { Delegations, IndexerState, UnbondingDelegations, Validators } from "@src/db/schema";
import { retryWithBackoff } from "@src/lib/retry-with-backoff/retry-with-backoff";
import { AccountInterner } from "@src/pipeline/balance/account-interner.service";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { Page, SnapshotDelegation, SnapshotUnbondingEntry, SnapshotValidator } from "@src/staking/staking-query";
import {
  decodeValidatorDelegations,
  decodeValidators,
  decodeValidatorUnbonding,
  encodeValidatorDelegationsRequest,
  encodeValidatorsRequest,
  encodeValidatorUnbondingRequest,
  VALIDATOR_DELEGATIONS_PATH,
  VALIDATOR_UNBONDING_PATH,
  VALIDATORS_PATH
} from "@src/staking/staking-query";
import {
  decodeCommission,
  decodeOutstandingRewards,
  encodeCommissionRequest,
  encodeOutstandingRewardsRequest,
  VALIDATOR_COMMISSION_PATH,
  VALIDATOR_OUTSTANDING_REWARDS_PATH
} from "@src/staking/validator-rewards-query";

/** Validators whose delegations and unbonding are fetched at once. Kept small so a single archival node is not flooded with parallel TLS handshakes. */
const SNAPSHOT_FETCH_CONCURRENCY = 2;
const SNAPSHOT_QUERY_RETRIES = 5;
const SNAPSHOT_QUERY_RETRY_BASE_MS = 1_000;

/** The `indexer_state` stream that holds the height the stored stake was read at. */
export const STAKING_SNAPSHOT_STREAM = "staking-snapshot";

interface ValidatorRewards {
  outstandingRewards: FeeCoin[];
  accumulatedCommission: FeeCoin[];
}

interface ValidatorStake {
  delegations: SnapshotDelegation[];
  unbonding: SnapshotUnbondingEntry[];
  rewards: ValidatorRewards;
}

/**
 * Reconciles validators, delegations and unbonding to the chain's own answer, because delegation *shares*
 * cannot be derived exactly from messages — the token↔share rate drifts with every reward and slash. The
 * whole set is fetched before any write, so a failed query aborts the run without touching the tables.
 * Delegations and unbonding are fully replaced (an entry vanishes silently once it matures or fully
 * undelegates); validators are upserted in full from the chain query, including descriptor, commission
 * and addresses.
 */
@singleton()
export class StakingSnapshotService {
  readonly #db: ChainDatabase;
  readonly #rpc: RpcClientPool;
  readonly #interner: AccountInterner;
  readonly #logger: LoggerService;

  constructor(
    @inject(CHAIN_DB) db: ChainDatabase,
    @inject(RpcClientPool) rpc: RpcClientPool,
    @inject(AccountInterner) interner: AccountInterner,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#db = db;
    this.#rpc = rpc;
    this.#interner = interner;
    this.#logger = logger;
    this.#logger.setContext("STAKING_SNAPSHOT");
  }

  async snapshot(height: number, isStopped: () => boolean = () => false): Promise<void> {
    const validators = await this.#fetchAll(height, VALIDATORS_PATH, encodeValidatorsRequest, decodeValidators, isStopped);
    if (validators.length === 0) {
      this.#logger.warn({ event: "STAKING_SNAPSHOT_NO_VALIDATORS", height });
      return;
    }

    const delegations: SnapshotDelegation[] = [];
    const unbonding: SnapshotUnbondingEntry[] = [];
    const rewards = new Map<string, ValidatorRewards>();
    for (const batch of chunk(validators, SNAPSHOT_FETCH_CONCURRENCY)) {
      const stakes = await Promise.all(batch.map(({ operatorAddress }) => this.#fetchValidatorStake(height, operatorAddress, isStopped)));
      stakes.forEach((stake, index) => {
        delegations.push(...stake.delegations);
        unbonding.push(...stake.unbonding);
        rewards.set(batch[index].operatorAddress, stake.rewards);
      });
    }

    const accountIds = await this.#interner.resolve([
      ...delegations.map(delegation => delegation.delegatorAddress),
      ...unbonding.map(entry => entry.delegatorAddress)
    ]);

    await this.#db.transaction(async tx => {
      await this.#upsertValidators(tx, validators, rewards);
      await this.#replaceDelegations(tx, delegations, accountIds);
      await this.#replaceUnbonding(tx, unbonding, accountIds);
      await this.#recordHeight(tx, height);
    });

    this.#logger.info({
      event: "STAKING_SNAPSHOT_WRITTEN",
      height,
      validators: validators.length,
      delegations: delegations.length,
      unbonding: unbonding.length
    });
  }

  /** Overwrites rather than only moving forward, since the height has to be the one of the rows just written. */
  async #recordHeight(tx: ChainTransaction, height: number): Promise<void> {
    const state = { lastHeight: height, updatedAt: new Date() };
    await tx
      .insert(IndexerState)
      .values({ stream: STAKING_SNAPSHOT_STREAM, ...state })
      .onConflictDoUpdate({ target: IndexerState.stream, set: state });
  }

  /** A validator's delegations, unbonding entries and rewards fetched concurrently; all are read-only and pinned to `height`. */
  async #fetchValidatorStake(height: number, operatorAddress: string, isStopped: () => boolean): Promise<ValidatorStake> {
    const [delegations, unbonding, outstandingRewards, accumulatedCommission] = await Promise.all([
      this.#fetchAll(
        height,
        VALIDATOR_DELEGATIONS_PATH,
        key => encodeValidatorDelegationsRequest(operatorAddress, key),
        value => decodeValidatorDelegations(operatorAddress, value),
        isStopped
      ),
      this.#fetchAll(
        height,
        VALIDATOR_UNBONDING_PATH,
        key => encodeValidatorUnbondingRequest(operatorAddress, key),
        value => decodeValidatorUnbonding(operatorAddress, value),
        isStopped
      ),
      this.#query(height, VALIDATOR_OUTSTANDING_REWARDS_PATH, encodeOutstandingRewardsRequest(operatorAddress), isStopped).then(decodeOutstandingRewards),
      this.#query(height, VALIDATOR_COMMISSION_PATH, encodeCommissionRequest(operatorAddress), isStopped).then(decodeCommission)
    ]);
    return { delegations, unbonding, rewards: { outstandingRewards, accumulatedCommission } };
  }

  /** Walks a paginated staking query to exhaustion, following the node's `next_key` cursor across pages. */
  async #fetchAll<T>(
    height: number,
    path: string,
    encode: (key: Uint8Array) => string,
    decode: (value: string | null) => Page<T>,
    isStopped: () => boolean
  ): Promise<T[]> {
    const items: T[] = [];
    let key: Uint8Array = new Uint8Array();

    for (;;) {
      const page = decode(await this.#query(height, path, encode(key), isStopped));
      items.push(...page.items);
      if (!page.nextKey) {
        return items;
      }
      key = page.nextKey;
    }
  }

  async #query(height: number, path: string, request: string, isStopped: () => boolean): Promise<string | null> {
    if (isStopped()) {
      throw new Error("Staking snapshot stopped");
    }
    const response = await retryWithBackoff(() => this.#rpc.abciQuery(path, request, height), {
      maxAttempts: SNAPSHOT_QUERY_RETRIES,
      baseDelayMs: SNAPSHOT_QUERY_RETRY_BASE_MS,
      shouldRethrow: () => isStopped(),
      onRetry: (error, attempt, delayMs) => this.#logger.warn({ event: "STAKING_SNAPSHOT_QUERY_RETRY", path, height, attempt, delayMs, error })
    });
    return response.value;
  }

  /** Upserts the full validator row, including the consensus `hexAddress` derived from the query's pubkey, so post-genesis validators are not left with a null one. */
  async #upsertValidators(tx: ChainTransaction, validators: SnapshotValidator[], rewards: Map<string, ValidatorRewards>): Promise<void> {
    const rows = validators.map(validator => ({
      operatorAddress: validator.operatorAddress,
      hexAddress: validator.hexAddress,
      accountAddress: validator.accountAddress,
      moniker: validator.moniker,
      identity: validator.identity,
      website: validator.website,
      details: validator.details,
      securityContact: validator.securityContact,
      commissionRate: validator.commissionRate,
      commissionMaxRate: validator.commissionMaxRate,
      commissionMaxChangeRate: validator.commissionMaxChangeRate,
      minSelfDelegation: validator.minSelfDelegation,
      jailed: validator.jailed,
      status: validator.status,
      tokens: validator.tokens,
      delegatorShares: validator.delegatorShares,
      unbondingHeight: validator.unbondingHeight,
      unbondingTime: validator.unbondingTime,
      ...rewards.get(validator.operatorAddress)
    }));

    for (const rowChunk of chunk(rows, INSERT_CHUNK_SIZE)) {
      await tx
        .insert(Validators)
        .values(rowChunk)
        .onConflictDoUpdate({
          target: Validators.operatorAddress,
          set: {
            hexAddress: sql`excluded.hex_address`,
            accountAddress: sql`excluded.account_address`,
            moniker: sql`excluded.moniker`,
            identity: sql`excluded.identity`,
            website: sql`excluded.website`,
            details: sql`excluded.details`,
            securityContact: sql`excluded.security_contact`,
            commissionRate: sql`excluded.commission_rate`,
            commissionMaxRate: sql`excluded.commission_max_rate`,
            commissionMaxChangeRate: sql`excluded.commission_max_change_rate`,
            minSelfDelegation: sql`excluded.min_self_delegation`,
            jailed: sql`excluded.jailed`,
            status: sql`excluded.status`,
            tokens: sql`excluded.tokens`,
            delegatorShares: sql`excluded.delegator_shares`,
            unbondingHeight: sql`excluded.unbonding_height`,
            unbondingTime: sql`excluded.unbonding_time`,
            outstandingRewards: sql`excluded.outstanding_rewards`,
            accumulatedCommission: sql`excluded.accumulated_commission`
          }
        });
    }
  }

  /**
   * Delete-then-insert, ignoring PK collisions so two overlapping snapshots (rolling deploy) duplicate
   * work instead of aborting. A DELETE that started before the other writer committed will not see those
   * new rows; the insert then no-ops on the same keys rather than raising 23505.
   */
  async #replaceDelegations(tx: ChainTransaction, delegations: SnapshotDelegation[], accountIds: Map<string, number>): Promise<void> {
    await tx.delete(Delegations);

    const rows = delegations.map(delegation => ({
      delegatorAccountId: this.#requireId(accountIds, delegation.delegatorAddress),
      validatorOperatorAddress: delegation.validatorOperatorAddress,
      shares: delegation.shares
    }));

    await insertChunked(tx, Delegations, rows);
  }

  /** Same delete-then-insert as delegations: vanished entries disappear, concurrent writers do not abort. */
  async #replaceUnbonding(tx: ChainTransaction, unbonding: SnapshotUnbondingEntry[], accountIds: Map<string, number>): Promise<void> {
    await tx.delete(UnbondingDelegations);

    const rows = unbonding.map(entry => ({
      delegatorAccountId: this.#requireId(accountIds, entry.delegatorAddress),
      validatorOperatorAddress: entry.validatorOperatorAddress,
      creationHeight: entry.creationHeight,
      completionTime: entry.completionTime,
      initialBalance: entry.initialBalance,
      balance: entry.balance
    }));

    await insertChunked(tx, UnbondingDelegations, rows);
  }

  #requireId(accountIds: Map<string, number>, address: string): number {
    const accountId = accountIds.get(address);
    if (accountId === undefined) {
      throw new Error(`No interned account id for delegator ${address}`);
    }
    return accountId;
  }
}
