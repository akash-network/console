import { netConfig } from "@akashnetwork/net";
import { inject, singleton } from "tsyringe";
import { Agent } from "undici";

import type { EnvConfig } from "@src/config/env.config";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import { LoggerService } from "@src/providers/logging.provider";
import type { RpcAbciQueryResult, RpcBlockResult, RpcBlockResultsResult, RpcGenesisChunkResult, RpcStatusResult } from "@src/rpc/rpc-types";

interface RpcNodeState {
  endpoint: string;
  name: string;
  inFlight: number;
  unhealthyUntil: number;
  consecutiveFailures: number;
}

/** A node that keeps failing is benched for twice as long each time, but never longer than this unless the configured cooldown is longer. */
const MAX_NODE_COOLDOWN_MS = 15 * 60_000;

export interface RpcRequestOptions {
  /** A node, by its name, to leave out of this request, so the answer comes from a different node than an earlier one. */
  excludeNode?: string;
}

/** A response and the name of the node that served it; the name is the endpoint's host, which never carries a path or query token. */
export interface RpcSourced<T> {
  result: T;
  node: string;
}

interface RpcEnvelope<T> {
  result?: T;
  error?: unknown;
}

@singleton()
export class RpcClientPool {
  readonly #nodes: RpcNodeState[];
  readonly #timeoutMs: number;
  readonly #cooldownMs: number;
  /**
   * AbortSignal.timeout only bounds the whole request. undici's default connect timeout is 10s and is
   * independent of that signal, which is too short for a loaded archival node.
   */
  readonly #dispatcher: Agent;
  readonly #logger: LoggerService;

  constructor(@inject(APP_CONFIG) config: EnvConfig, @inject(LoggerService) logger: LoggerService) {
    const endpoints = config.RPC_NODE_ENDPOINTS
      ? config.RPC_NODE_ENDPOINTS.split(",")
          .map(endpoint => endpoint.trim())
          .filter(Boolean)
      : netConfig.getAllBaseRpcUrls(config.NETWORK);

    if (endpoints.length === 0) {
      throw new Error(`No RPC endpoints available for network ${config.NETWORK}`);
    }

    const names = nodeNames(endpoints);
    this.#nodes = endpoints.map((endpoint, index) => ({
      endpoint: endpoint.replace(/\/$/, ""),
      name: names[index],
      inFlight: 0,
      unhealthyUntil: 0,
      consecutiveFailures: 0
    }));
    this.#timeoutMs = config.RPC_TIMEOUT_MS;
    this.#cooldownMs = config.RPC_NODE_COOLDOWN_MS;
    this.#dispatcher = new Agent({ connectTimeout: this.#timeoutMs, headersTimeout: this.#timeoutMs, bodyTimeout: this.#timeoutMs });
    this.#logger = logger;
    this.#logger.setContext("RPC_POOL");
  }

  async getStatus(): Promise<RpcStatusResult> {
    return await this.#get<RpcStatusResult>("/status");
  }

  async getTipHeight(): Promise<number> {
    const status = await this.getStatus();
    return parseInt(status.sync_info.latest_block_height);
  }

  async getBlock(height: number): Promise<RpcBlockResult> {
    return (await this.getSourcedBlock(height)).result;
  }

  async getSourcedBlock(height: number, options: RpcRequestOptions = {}): Promise<RpcSourced<RpcBlockResult>> {
    return await this.#getSourced<RpcBlockResult>(`/block?height=${height}`, undefined, options);
  }

  async getBlockResults(height: number, options: RpcRequestOptions = {}): Promise<RpcBlockResultsResult> {
    return (await this.#getSourced<RpcBlockResultsResult>(`/block_results?height=${height}`, undefined, options)).result;
  }

  async getGenesisChunk(chunk: number): Promise<RpcGenesisChunkResult> {
    return await this.#get<RpcGenesisChunkResult>(`/genesis_chunked?chunk=${chunk}`);
  }

  /**
   * Runs an ABCI query against historical state at `height`. Reconciliation reads bank balances at the
   * indexer's checkpoint height (not the moving tip), which requires an unpruned node — sandbox is archival.
   */
  async abciQuery(path: string, dataHex: string, height: number): Promise<RpcAbciQueryResult["response"]> {
    const result = await this.#get<RpcAbciQueryResult>(
      `/abci_query?path=${encodeURIComponent(`"${path}"`)}&data=0x${dataHex}&height=${height}&prove=false`,
      result => {
        if (result.response.code) {
          throw new Error(`abci_query ${path} failed at height ${height}: ${result.response.log ?? `code ${result.response.code}`}`);
        }
      }
    );

    return result.response;
  }

  /**
   * A `validate` failure is treated like a transport failure so the failover loop tries the next node: a pruned
   * node answering HTTP 200 with a non-zero ABCI code (e.g. "height not available") must fail over to an archival one.
   */
  async #get<T>(path: string, validate?: (result: T) => void): Promise<T> {
    return (await this.#getSourced(path, validate, {})).result;
  }

  async #getSourced<T>(path: string, validate: ((result: T) => void) | undefined, options: RpcRequestOptions): Promise<RpcSourced<T>> {
    const errors: unknown[] = [];
    const eligible = this.#nodes.filter(node => node.name !== options.excludeNode);

    if (eligible.length === 0) {
      throw new NoOtherRpcNodeError(`No RPC node other than ${options.excludeNode} is configured for ${path}`);
    }

    for (const node of this.#candidates(eligible)) {
      node.inFlight++;
      try {
        const result = await this.#fetchFromNode<T>(node.endpoint, path);
        validate?.(result);
        node.unhealthyUntil = 0;
        node.consecutiveFailures = 0;
        return { result, node: node.name };
      } catch (error) {
        errors.push(error);
        node.consecutiveFailures++;
        const cooldownMs = this.#cooldownAfter(node.consecutiveFailures);
        node.unhealthyUntil = Date.now() + cooldownMs;
        this.#logger.warn({ event: "RPC_NODE_FAILED", endpoint: node.endpoint, path, consecutiveFailures: node.consecutiveFailures, cooldownMs, error });
      } finally {
        node.inFlight--;
      }
    }

    throw new AggregateError(errors, `All RPC nodes failed for ${path}`);
  }

  async #fetchFromNode<T>(endpoint: string, path: string): Promise<T> {
    const response = await fetch(`${endpoint}${path}`, { signal: AbortSignal.timeout(this.#timeoutMs), dispatcher: this.#dispatcher } as RequestInit);

    if (!response.ok) {
      throw new Error(`RPC responded with status ${response.status}`);
    }

    const envelope = (await response.json()) as RpcEnvelope<T>;

    if (envelope.error || envelope.result === undefined) {
      throw new Error(`RPC returned an error payload: ${JSON.stringify(envelope.error ?? "empty result")}`);
    }

    return envelope.result;
  }

  #cooldownAfter(consecutiveFailures: number): number {
    return Math.min(this.#cooldownMs * 2 ** (consecutiveFailures - 1), Math.max(this.#cooldownMs, MAX_NODE_COOLDOWN_MS));
  }

  #candidates(eligible: RpcNodeState[]): RpcNodeState[] {
    const now = Date.now();
    const healthy = eligible.filter(node => node.unhealthyUntil <= now);
    const pool = healthy.length > 0 ? healthy : eligible;
    return [...pool].sort((a, b) => a.inFlight - b.inFlight);
  }
}

/** Raised when a request has to come from a node other than the excluded one and the pool has no other node at all. */
export class NoOtherRpcNodeError extends Error {}

/** Two endpoints on one host (say, behind different tokens) get the endpoint's position appended, so excluding one never excludes the other. */
function nodeNames(endpoints: string[]): string[] {
  const hosts = endpoints.map((endpoint, index) => (URL.canParse(endpoint) && new URL(endpoint).host) || `node-${index}`);
  return hosts.map((host, index) => (hosts.indexOf(host) === hosts.lastIndexOf(host) ? host : `${host}#${index}`));
}
