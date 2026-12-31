import { inject, singleton } from "tsyringe";

import type { EnvConfig } from "@src/config/env.config";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { Fetch } from "@src/providers/fetch.provider";
import { FETCH } from "@src/providers/fetch.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import { PUBLISHED_TOKENS } from "@src/services/tokens/published-tokens";
import { denomOfPath } from "@src/services/tokens/token-denom";
import { decodeTokenPaths, encodeTokenPathsRequest, TOKEN_PATHS_PATH } from "@src/services/tokens/token-paths-query";
import { TokensRepository } from "@src/services/tokens/tokens.repository";

/** ACT is spent at a dollar each on Akash and trades nowhere, so no market quotes it. */
const FIXED_PRICES_USD: ReadonlyArray<[denom: string, price: number]> = [["uact", 1]];

type SimplePriceResponse = Record<string, { usd?: number | null } | undefined>;

/** Finds out where each token on the chain came from, how many accounts hold it and what it is worth. */
@singleton()
export class TokensJob {
  readonly #rpc: RpcClientPool;
  readonly #repository: TokensRepository;
  readonly #fetch: Fetch;
  readonly #config: EnvConfig;
  readonly #logger: LoggerService;

  constructor(
    @inject(RpcClientPool) rpc: RpcClientPool,
    @inject(TokensRepository) repository: TokensRepository,
    @inject(FETCH) fetch: Fetch,
    @inject(APP_CONFIG) config: EnvConfig,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#rpc = rpc;
    this.#repository = repository;
    this.#fetch = fetch;
    this.#config = config;
    this.#logger = logger;
    this.#logger.setContext("TOKENS");
  }

  async run(signal: AbortSignal): Promise<void> {
    const [paths, marketPrices] = await Promise.all([this.#fetchPaths(signal), this.#fetchPrices(signal)]);
    const pricesUsd = new Map([...marketPrices, ...FIXED_PRICES_USD]);
    const saved = await this.#repository.save({ paths, pricesUsd, time: new Date() });

    this.#logger.info(saved === null ? { event: "TOKENS_SKIPPED_DURING_REPLAY" } : { event: "TOKENS_WRITTEN", tokens: saved, priced: pricesUsd.size });
  }

  async #fetchPaths(signal: AbortSignal): Promise<Map<string, string>> {
    const height = await this.#rpc.getTipHeight();
    const paths = new Map<string, string>();
    let pageKey: Uint8Array | null = new Uint8Array();

    while (pageKey) {
      signal.throwIfAborted();
      const page = decodeTokenPaths((await this.#rpc.abciQuery(TOKEN_PATHS_PATH, encodeTokenPathsRequest(pageKey), height)).value);
      page.items.filter(({ denom, path }) => denomOfPath(path) === denom).forEach(({ denom, path }) => paths.set(denom, path));
      pageKey = page.nextKey;
    }

    return paths;
  }

  /** A market that does not answer leaves the last known prices in place, which the API stops showing after a day. */
  async #fetchPrices(signal: AbortSignal): Promise<Map<string, number>> {
    if (!this.#config.PRICE_COINGECKO_ID) return new Map();

    const ids = [...new Set(PUBLISHED_TOKENS.flatMap(({ coingeckoId }) => coingeckoId ?? []))];
    try {
      const response = await this.#fetch(`${this.#config.COINGECKO_API_URL}/simple/price?ids=${ids.join(",")}&vs_currencies=usd&precision=full`, { signal });
      if (!response.ok) throw new Error(`Token prices request failed with status ${response.status}`);

      const quotes = (await response.json()) as SimplePriceResponse;
      return new Map(
        PUBLISHED_TOKENS.flatMap(({ path, coingeckoId }) => {
          const price = coingeckoId === null ? undefined : quotes[coingeckoId]?.usd;
          return price ? [[denomOfPath(path), price] as const] : [];
        })
      );
    } catch (error) {
      signal.throwIfAborted();
      this.#logger.warn({ event: "TOKEN_PRICES_UNAVAILABLE", error });
      return new Map();
    }
  }
}
