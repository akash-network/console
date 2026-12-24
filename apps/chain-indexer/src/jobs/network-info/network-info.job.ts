import { inject, singleton } from "tsyringe";

import type { FeeCoin, NetworkParams } from "@src/db/schema";
import {
  ANNUAL_PROVISIONS_PATH,
  bondDenomOf,
  bondedRatioOf,
  COMMUNITY_POOL_PATH,
  decodeAnnualProvisions,
  decodeCommunityPool,
  decodeInflation,
  decodeSoftware,
  decodeStakingPool,
  decodeTotalSupply,
  encodeTotalSupplyRequest,
  INFLATION_PATH,
  NODE_INFO_PATH,
  PARAMS_QUERIES,
  STAKING_POOL_PATH,
  TOTAL_SUPPLY_PATH
} from "@src/network-info/network-info-query";
import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import { NetworkInfoRepository } from "@src/services/network-info/network-info.repository";

const EMPTY_REQUEST = "";

/**
 * Snapshots the chain's supply, staking pool, inflation, community pool and module params, every query pinned to the
 * tip height the run starts at so the figures agree with each other. Any failed query fails the run and keeps the
 * previous snapshot, since a partial one would mix fresh and missing figures.
 */
@singleton()
export class NetworkInfoJob {
  readonly #rpc: RpcClientPool;
  readonly #repository: NetworkInfoRepository;
  readonly #logger: LoggerService;

  constructor(
    @inject(RpcClientPool) rpc: RpcClientPool,
    @inject(NetworkInfoRepository) repository: NetworkInfoRepository,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#rpc = rpc;
    this.#repository = repository;
    this.#logger = logger;
    this.#logger.setContext("NETWORK_INFO");
  }

  async run(signal: AbortSignal): Promise<void> {
    const { sync_info: tip } = await this.#rpc.getStatus();
    const height = Number(tip.latest_block_height);

    const supply = await this.#fetchTotalSupply(height, signal);
    const pool = decodeStakingPool(await this.#query(STAKING_POOL_PATH, EMPTY_REQUEST, height, signal));
    const inflation = decodeInflation(await this.#query(INFLATION_PATH, EMPTY_REQUEST, height, signal));
    const annualProvisions = decodeAnnualProvisions(await this.#query(ANNUAL_PROVISIONS_PATH, EMPTY_REQUEST, height, signal));
    const communityPool = decodeCommunityPool(await this.#query(COMMUNITY_POOL_PATH, EMPTY_REQUEST, height, signal));
    const params = await this.#fetchParams(height, signal);
    const software = decodeSoftware(await this.#query(NODE_INFO_PATH, EMPTY_REQUEST, height, signal));
    const bondDenom = bondDenomOf(params);

    const saved = await this.#repository.save({
      height,
      time: new Date(tip.latest_block_time),
      supply,
      bondDenom,
      ...pool,
      bondedRatio: bondedRatioOf(pool.bondedTokens, supply, bondDenom),
      inflation,
      annualProvisions,
      communityPool,
      params,
      software
    });

    this.#logger.info({ event: saved ? "NETWORK_INFO_SNAPSHOT_WRITTEN" : "NETWORK_INFO_SNAPSHOT_SUPERSEDED", height, denoms: supply.length });
  }

  async #fetchTotalSupply(height: number, signal: AbortSignal): Promise<FeeCoin[]> {
    const supply: FeeCoin[] = [];
    let pageKey: Uint8Array | null = new Uint8Array();

    while (pageKey) {
      const page = decodeTotalSupply(await this.#query(TOTAL_SUPPLY_PATH, encodeTotalSupplyRequest(pageKey), height, signal));
      supply.push(...page.items);
      pageKey = page.nextKey;
    }

    return supply;
  }

  async #fetchParams(height: number, signal: AbortSignal): Promise<NetworkParams> {
    const params: NetworkParams = {};
    for (const { module, path, decode } of PARAMS_QUERIES) {
      params[module] = decode(await this.#query(path, EMPTY_REQUEST, height, signal));
    }
    return params;
  }

  async #query(path: string, dataHex: string, height: number, signal: AbortSignal): Promise<string | null> {
    signal.throwIfAborted();
    return (await this.#rpc.abciQuery(path, dataHex, height)).value;
  }
}
