import { countDistinct, desc, eq, sum } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { AccountBalances, Accounts, IndexerState } from "@src/db/schema";
import { mapWithConcurrency } from "@src/lib/map-with-concurrency/map-with-concurrency";
import type { CoinAmount } from "@src/pipeline/balance/coin-amount";
import { UNTRACKED_ACCOUNT_ADDRESSES } from "@src/pipeline/balance/module-address-registry";
import { SYNC_STREAM } from "@src/pipeline/block-committer.service";
import { readModulesUnderReplay } from "@src/pipeline/module-replay/replay-markers";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import {
  ALL_BALANCES_PATH,
  decodeAllBalances,
  decodeTotalSupply,
  encodeAllBalancesRequest,
  encodeTotalSupplyRequest,
  TOTAL_SUPPLY_PATH
} from "@src/reconcile/bank-query";
import type { CoinDiff } from "@src/reconcile/coin-diff";
import { diffCoins } from "@src/reconcile/coin-diff";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

const DEFAULT_SAMPLE_SIZE = 100;

/** Bounds concurrent ABCI round-trips so the sampled accounts load-balance across the RPC pool without flooding any single node. */
const RECONCILE_CONCURRENCY = 10;

interface AccountBalance {
  address: string;
  coins: CoinAmount[];
}

interface Ledger {
  accounts: number;
  totals: CoinAmount[];
  /** The highest-balance accounts, which carry the most reconciliation signal. */
  sampled: AccountBalance[];
}

/**
 * Proves the ledger matches the chain. At the indexer's `sync` checkpoint height it compares each sampled
 * account's current balance against the node's bank balance, and the ledger's total per denom, plus the
 * untracked system accounts' balances read from the chain, against the chain's supply. Querying at the
 * checkpoint (not the moving tip) keeps the comparison race-free.
 */
@singleton()
export class ReconcileService {
  readonly #db: ChainDatabase;
  readonly #rpc: RpcClientPool;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(RpcClientPool) rpc: RpcClientPool, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#rpc = rpc;
    this.#logger = logger;
    this.#logger.setContext("RECONCILE");
  }

  async reconcile({ sampleSize = DEFAULT_SAMPLE_SIZE }: { sampleSize?: number } = {}): Promise<boolean> {
    if (!Number.isInteger(sampleSize) || sampleSize <= 0) {
      this.#logger.error({ event: "RECONCILE_INVALID_SAMPLE_SIZE", sampleSize });
      return false;
    }

    const snapshot = await this.#readSnapshot(sampleSize);
    if (snapshot === undefined) {
      this.#logger.warn({ event: "RECONCILE_NO_CHECKPOINT" });
      return false;
    }
    if (snapshot.underReplay) {
      this.#logger.warn({ event: "RECONCILE_MODULE_UNDER_REPLAY", module: "balance", height: snapshot.height });
      return false;
    }

    const { height, ledger } = snapshot;
    this.#logger.info({ event: "RECONCILE_START", height, accounts: ledger.accounts, sampled: ledger.sampled.length });

    const accountMatches = await mapWithConcurrency(ledger.sampled, RECONCILE_CONCURRENCY, async account => {
      const chain = await this.#chainBalance(account.address, height);
      const diffs = diffCoins(chain, account.coins);
      if (diffs.length === 0) return true;
      this.#logger.error({ event: "RECONCILE_ACCOUNT_MISMATCH", address: account.address, diffs: format(diffs) });
      return false;
    });

    let mismatches = accountMatches.filter(matched => !matched).length;

    const chainSupply = decodeTotalSupply((await this.#rpc.abciQuery(TOTAL_SUPPLY_PATH, encodeTotalSupplyRequest(), height)).value);
    const untracked = await Promise.all([...UNTRACKED_ACCOUNT_ADDRESSES].map(address => this.#chainBalance(address, height)));
    const supplyDiffs = diffCoins(chainSupply, sumByDenom([...ledger.totals, ...untracked.flat()]));
    if (supplyDiffs.length > 0) {
      mismatches++;
      this.#logger.error({ event: "RECONCILE_SUPPLY_MISMATCH", diffs: format(supplyDiffs) });
    }

    const ok = mismatches === 0;
    this.#logger[ok ? "info" : "error"]({ event: ok ? "RECONCILE_OK" : "RECONCILE_FAILED", height, mismatches });
    return ok;
  }

  /**
   * Reads the checkpoint height and the ledger balances from one REPEATABLE READ snapshot. The committer advances
   * both in a single transaction, so reading them as two independent SELECTs could straddle a commit — stale height
   * against post-commit balances — and flag spurious mismatches on any account touched by that block.
   */
  /** While a balance replay owns the ledger, the sync checkpoint no longer means the balances are complete to that height, so there is nothing to compare yet. */
  async #readSnapshot(sampleSize: number): Promise<{ height: number; underReplay: true } | { height: number; underReplay: false; ledger: Ledger } | undefined> {
    return this.#db.transaction(
      async tx => {
        const height = await this.#readCheckpointHeight(tx);
        if (height === undefined) return undefined;
        if ((await readModulesUnderReplay(tx)).includes("balance")) return { height, underReplay: true as const };
        return { height, underReplay: false as const, ledger: await this.#readLedger(tx, sampleSize) };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  async #readCheckpointHeight(tx: ChainTransaction): Promise<number | undefined> {
    const [row] = await tx.select().from(IndexerState).where(eq(IndexerState.stream, SYNC_STREAM));
    return row?.lastHeight;
  }

  /** Adds the balances up in the database, because mainnet's million accounts do not fit in the memory of the parity job. */
  async #readLedger(tx: ChainTransaction, sampleSize: number): Promise<Ledger> {
    const [{ accounts }] = await tx.select({ accounts: countDistinct(AccountBalances.accountId) }).from(AccountBalances);
    const totals = await tx
      .select({ denom: AccountBalances.denom, amount: sum(AccountBalances.amount).mapWith(BigInt) })
      .from(AccountBalances)
      .groupBy(AccountBalances.denom);

    return { accounts, totals: totals.map(({ denom, amount }) => ({ denom, amount: amount ?? 0n })), sampled: await this.#readLargestAccounts(tx, sampleSize) };
  }

  async #readLargestAccounts(tx: ChainTransaction, limit: number): Promise<AccountBalance[]> {
    const largest = tx
      .select({ accountId: AccountBalances.accountId })
      .from(AccountBalances)
      .groupBy(AccountBalances.accountId)
      .orderBy(desc(sum(AccountBalances.amount)))
      .limit(limit)
      .as("largest");
    const rows = await tx
      .select({ address: Accounts.address, denom: AccountBalances.denom, amount: AccountBalances.amount })
      .from(AccountBalances)
      .innerJoin(largest, eq(AccountBalances.accountId, largest.accountId))
      .innerJoin(Accounts, eq(AccountBalances.accountId, Accounts.id));

    const coinsByAddress = new Map<string, CoinAmount[]>();
    for (const { address, denom, amount } of rows) {
      coinsByAddress.set(address, [...(coinsByAddress.get(address) ?? []), { denom, amount: BigInt(amount) }]);
    }

    return [...coinsByAddress].map(([address, coins]) => ({ address, coins }));
  }

  async #chainBalance(address: string, height: number): Promise<CoinAmount[]> {
    return decodeAllBalances((await this.#rpc.abciQuery(ALL_BALANCES_PATH, encodeAllBalancesRequest(address), height)).value);
  }
}

function sumByDenom(coins: CoinAmount[]): CoinAmount[] {
  const byDenom = new Map<string, bigint>();
  for (const { denom, amount } of coins) {
    byDenom.set(denom, (byDenom.get(denom) ?? 0n) + amount);
  }
  return [...byDenom].map(([denom, amount]) => ({ denom, amount }));
}

function format(diffs: CoinDiff[]): { denom: string; expected: string; actual: string }[] {
  return diffs.map(diff => ({ denom: diff.denom, expected: diff.expected.toString(), actual: diff.actual.toString() }));
}
