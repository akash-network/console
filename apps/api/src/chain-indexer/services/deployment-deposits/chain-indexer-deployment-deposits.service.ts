import { ApiError } from "@akashnetwork/openapi-sdk";
import { inject, singleton } from "tsyringe";

import type { DeploymentDeposited, LandingWindow } from "@src/billing/repositories/deployment-spend/deployment-spend.repository";
import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";

type ChainIndexerDeposit = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listDeploymentDeposits"]>>["data"]["deposits"][number];

interface DepositsFilter {
  owners: string[];
  dseq?: string;
  from: Date;
  to: Date;
}

/** chain-indexer takes at most this many owners in one request. */
const MAX_OWNERS_PER_REQUEST = 20;
const MAX_PAGE_SIZE = 1000;
const TRANSACTION_HASH_PATTERN = /^[0-9a-fA-F]{64}$/;

/** Serves the legacy deposit lookups of the deployment spend repository from chain-indexer. */
@singleton()
export class ChainIndexerDeploymentDepositsService {
  readonly #api: ChainIndexerApiClient;
  readonly #config: ChainIndexerConfig;

  constructor(@inject(CHAIN_INDEXER_API_CLIENT) api: ChainIndexerApiClient, @inject(CHAIN_INDEXER_CONFIG) config: ChainIndexerConfig) {
    this.#api = api;
    this.#config = config;
  }

  /** The legacy window includes the block at `until`, where chain-indexer's window ends before its `to`. */
  async findTopUpTxHashes({ owner, dseq, amount, since, until }: LandingWindow & { owner: string; dseq: string; amount: string }): Promise<string[]> {
    const deposits = await this.#listAll({ owners: [owner], dseq, from: since, to: new Date(until.getTime() + 1) });
    return deposits.filter(deposit => deposit.kind === "top_up" && deposit.amount === amount).flatMap(deposit => deposit.txHash ?? []);
  }

  async findTxResult(hash: string): Promise<{ isSucceeded: boolean } | undefined> {
    if (!TRANSACTION_HASH_PATTERN.test(hash)) return undefined;

    try {
      const { data } = await this.#api.v1.getTransaction({ hash }, { signal: this.#deadline() });
      return { isSucceeded: data.code === 0 };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    }
  }

  /** The block time chain-indexer's deposits reach, which is behind its newest block while it rebuilds its deployment events. */
  async findTip(): Promise<{ time: Date; isRebuilding: boolean } | undefined> {
    try {
      const { data } = await this.#api.v1.getDeploymentDepositsTip({}, { signal: this.#deadline() });
      return { time: new Date(data.datetime), isRebuilding: data.rebuilding };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    }
  }

  async findDeposits({ owners, from, to }: { owners: string[]; from: Date; to: Date }): Promise<DeploymentDeposited[]> {
    if (!owners.length || from >= to) return [];

    const depositedByKey = new Map<string, DeploymentDeposited & { microUsd: number }>();
    for (let start = 0; start < owners.length; start += MAX_OWNERS_PER_REQUEST) {
      const deposits = await this.#listAll({ owners: owners.slice(start, start + MAX_OWNERS_PER_REQUEST), from, to });
      for (const deposit of deposits) {
        const txHash = deposit.kind === "top_up" ? deposit.txHash : null;
        const key = [deposit.owner, deposit.dseq, deposit.kind, txHash].join("/");
        const total = depositedByKey.get(key) ?? { owner: deposit.owner, dseq: deposit.dseq, kind: deposit.kind, txHash, depositedMicroUsd: "0", microUsd: 0 };
        total.microUsd += deposit.microUsd;
        depositedByKey.set(key, total);
      }
    }

    return Array.from(depositedByKey.values(), ({ microUsd, ...deposited }) => ({ ...deposited, depositedMicroUsd: String(microUsd) }));
  }

  async #listAll({ owners, dseq, from, to }: DepositsFilter): Promise<ChainIndexerDeposit[]> {
    const deposits: ChainIndexerDeposit[] = [];
    let after: string | undefined;

    do {
      const { data } = await this.#api.v1.listDeploymentDeposits(
        { owners: owners.join(","), dseq, from: from.toISOString(), to: to.toISOString(), limit: MAX_PAGE_SIZE, after },
        { signal: this.#deadline() }
      );
      deposits.push(...data.deposits);
      after = data.nextCursor ?? undefined;
    } while (after);

    return deposits;
  }

  #deadline(): AbortSignal {
    return AbortSignal.timeout(this.#config.CHAIN_INDEXER_REQUEST_TIMEOUT_MS);
  }
}
