import { inject, singleton } from "tsyringe";

import { retryWithBackoff } from "@src/lib/retry-with-backoff/retry-with-backoff";
import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { Page } from "@src/staking/staking-query";

const MAX_ATTEMPTS = 4;
const RETRY_BASE_MS = 1_000;

interface ReadOptions {
  height: number;
  signal: AbortSignal;
}

/** Asks the chain about one past height, and asks again when every node failed, so a node's hiccup is not taken for a failed check. */
@singleton()
export class ChainStateReader {
  readonly #rpc: RpcClientPool;
  readonly #logger: LoggerService;

  constructor(@inject(RpcClientPool) rpc: RpcClientPool, @inject(LoggerService) logger: LoggerService) {
    this.#rpc = rpc;
    this.#logger = logger;
    this.#logger.setContext("CHAIN_STATE_READER");
  }

  async read(path: string, request: string, { height, signal }: ReadOptions): Promise<string | null> {
    return this.retry(async () => (await this.#rpc.abciQuery(path, request, height)).value, { what: path, height, signal });
  }

  async readAll<T>(path: string, encode: (pageKey: Uint8Array) => string, decode: (value: string | null) => Page<T>, options: ReadOptions): Promise<T[]> {
    const items: T[] = [];
    let pageKey: Uint8Array | null = new Uint8Array();

    while (pageKey) {
      const page = decode(await this.read(path, encode(pageKey), options));
      items.push(...page.items);
      pageKey = page.nextKey;
    }

    return items;
  }

  async retry<T>(request: () => Promise<T>, { what, height, signal }: ReadOptions & { what: string }): Promise<T> {
    signal.throwIfAborted();
    return retryWithBackoff(request, {
      maxAttempts: MAX_ATTEMPTS,
      baseDelayMs: RETRY_BASE_MS,
      shouldRethrow: () => signal.aborted,
      onRetry: (error, attempt, delayMs) => this.#logger.warn({ event: "CHAIN_STATE_READ_RETRY", what, height, attempt, delayMs, error })
    });
  }
}
