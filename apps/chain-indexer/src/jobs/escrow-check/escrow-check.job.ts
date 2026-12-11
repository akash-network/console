import { eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { decFromString } from "@src/akash/dec";
import { Accounts, Deployments, IndexerState, Leases } from "@src/db/schema";
import {
  ACTIVE_DEPLOYMENTS_PATH,
  decodeActiveDeployments,
  decodeOpenLeases,
  encodeActiveDeploymentsRequest,
  encodeOpenLeasesRequest,
  OPEN_LEASE_STATES,
  OPEN_LEASES_PATH
} from "@src/jobs/escrow-check/escrow-chain-query";
import type { EscrowAccount, EscrowDifference, EscrowPayment, EscrowState } from "@src/jobs/escrow-check/escrow-diff";
import { deploymentKey, diffEscrow } from "@src/jobs/escrow-check/escrow-diff";
import { SYNC_STREAM } from "@src/pipeline/block-committer.service";
import { readModulesUnderReplay } from "@src/pipeline/module-replay/replay-markers";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { Page } from "@src/staking/staking-query";

const MAX_DIFFERENCES_LOGGED = 50;

interface IndexSnapshot {
  height: number;
  open: EscrowState;
  /** Deployments the settlement closed at an overdraw that the chain may still hold open, and may still add leases to, until its own close event. */
  awaitingChainClose: Set<string>;
}

/**
 * Compares the escrow funds of every open deployment and the payment of every open lease with the chain's own
 * state at the sync checkpoint, so a keeper change the settlement port has not followed shows up within a day.
 */
@singleton()
export class EscrowCheckJob {
  readonly #db: ChainDatabase;
  readonly #rpc: RpcClientPool;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(RpcClientPool) rpc: RpcClientPool, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#rpc = rpc;
    this.#logger = logger;
    this.#logger.setContext("ESCROW_CHECK");
  }

  async run(signal: AbortSignal): Promise<void> {
    const snapshot = await this.#readIndexSnapshot();
    if (snapshot === "no-checkpoint" || snapshot === "under-replay") {
      this.#logger.warn({ event: "ESCROW_CHECK_SKIPPED", reason: snapshot });
      return;
    }

    const { height, awaitingChainClose } = snapshot;
    const open = withoutDeployments(snapshot.open, awaitingChainClose);
    const chain = withoutDeployments(await this.#readChain(height, signal), awaitingChainClose);
    const differences = diffEscrow(chain, open);
    const counts = { height, deployments: open.accounts.length, leases: open.payments.length, differences: differences.length };

    if (differences.length === 0) {
      this.#logger.info({ event: "ESCROW_CHECK_OK", ...counts });
      return;
    }

    for (const difference of differences.slice(0, MAX_DIFFERENCES_LOGGED)) {
      this.#logger.error({ event: "ESCROW_CHECK_DIFFERENCE", height, ...withAmountsAsText(difference) });
    }
    throw new Error(`Escrow check found ${differences.length} difference(s) with the chain at height ${height}`);
  }

  /** The committer advances the checkpoint and the escrow rows in one transaction, so they are read from one snapshot. */
  async #readIndexSnapshot(): Promise<IndexSnapshot | "no-checkpoint" | "under-replay"> {
    return this.#db.transaction(
      async tx => {
        const [checkpoint] = await tx.select().from(IndexerState).where(eq(IndexerState.stream, SYNC_STREAM));
        if (!checkpoint) return "no-checkpoint";
        if ((await readModulesUnderReplay(tx)).includes("akash")) return "under-replay";

        return {
          height: checkpoint.lastHeight,
          open: { accounts: await this.#readOpenDeployments(tx), payments: await this.#readOpenLeases(tx) },
          awaitingChainClose: await this.#readDeploymentsAwaitingChainClose(tx)
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  async #readOpenDeployments(tx: ChainTransaction): Promise<EscrowAccount[]> {
    const rows = await tx.execute<{ owner: string; dseq: string; balance: string }>(sql`
      SELECT ${Accounts.address} AS owner, ${Deployments.dseq}::text AS dseq, ${Deployments.balance}::text AS balance
      FROM ${Deployments}
      INNER JOIN ${Accounts} ON ${Accounts.id} = ${Deployments.ownerAccountId}
      WHERE ${Deployments.closedHeight} IS NULL
    `);

    return rows.map(row => ({ owner: row.owner, dseq: row.dseq, funds: decFromString(row.balance) }));
  }

  async #readOpenLeases(tx: ChainTransaction): Promise<EscrowPayment[]> {
    const rows = await tx.execute<{
      owner: string;
      dseq: string;
      gseq: number;
      oseq: number;
      bseq: number;
      provider: string;
      withdrawn: string;
      balance: string;
    }>(sql`
      SELECT
        owner.address AS owner,
        ${Deployments.dseq}::text AS dseq,
        ${Leases.gseq} AS gseq,
        ${Leases.oseq} AS oseq,
        ${Leases.bseq} AS bseq,
        provider.address AS provider,
        ${Leases.withdrawnAmount}::text AS withdrawn,
        ${Leases.balance}::text AS balance
      FROM ${Leases}
      INNER JOIN ${Deployments} ON ${Deployments.id} = ${Leases.deploymentId}
      INNER JOIN ${Accounts} AS owner ON owner.id = ${Deployments.ownerAccountId}
      INNER JOIN ${Accounts} AS provider ON provider.id = ${Leases.providerAccountId}
      WHERE ${Leases.closedHeight} IS NULL
    `);

    return rows.map(row => ({ ...row, withdrawn: decFromString(row.withdrawn), balance: decFromString(row.balance) }));
  }

  async #readDeploymentsAwaitingChainClose(tx: ChainTransaction): Promise<Set<string>> {
    const rows = await tx.execute<{ owner: string; dseq: string }>(sql`
      SELECT DISTINCT ${Accounts.address} AS owner, ${Deployments.dseq}::text AS dseq
      FROM ${Leases}
      INNER JOIN ${Deployments} ON ${Deployments.id} = ${Leases.deploymentId}
      INNER JOIN ${Accounts} ON ${Accounts.id} = ${Deployments.ownerAccountId}
      WHERE ${Leases.closedBySettlement}
    `);

    return new Set(rows.map(deploymentKey));
  }

  async #readChain(height: number, signal: AbortSignal): Promise<EscrowState> {
    const accounts = await this.#fetchAll(height, ACTIVE_DEPLOYMENTS_PATH, encodeActiveDeploymentsRequest, decodeActiveDeployments, signal);
    const payments: EscrowPayment[] = [];
    for (const state of OPEN_LEASE_STATES) {
      payments.push(...(await this.#fetchAll(height, OPEN_LEASES_PATH, pageKey => encodeOpenLeasesRequest(state, pageKey), decodeOpenLeases, signal)));
    }

    return { accounts, payments };
  }

  async #fetchAll<T>(
    height: number,
    path: string,
    encode: (pageKey: Uint8Array) => string,
    decode: (value: string | null) => Page<T>,
    signal: AbortSignal
  ): Promise<T[]> {
    const items: T[] = [];
    let pageKey: Uint8Array | null = new Uint8Array();

    while (pageKey) {
      signal.throwIfAborted();
      const page = decode((await this.#rpc.abciQuery(path, encode(pageKey), height)).value);
      items.push(...page.items);
      pageKey = page.nextKey;
    }

    return items;
  }
}

function withoutDeployments(state: EscrowState, excluded: Set<string>): EscrowState {
  return {
    accounts: state.accounts.filter(account => !excluded.has(deploymentKey(account))),
    payments: state.payments.filter(payment => !excluded.has(deploymentKey(payment)))
  };
}

function withAmountsAsText(difference: EscrowDifference): Record<string, unknown> {
  return JSON.parse(JSON.stringify(difference, (_key, value) => (typeof value === "bigint" ? value.toString() : value)));
}
