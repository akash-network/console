import { netConfig } from "@akashnetwork/net";
import { setTimeout as delay } from "node:timers/promises";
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
  consecutiveBehindTip: number;
  latencyEwmaMs: number | null;
}

/** A node that keeps failing is benched for twice as long each time, but never longer than this unless the configured cooldown is longer. */
const MAX_NODE_COOLDOWN_MS = 15 * 60_000;

/** Weight of the newest sample in a node's moving latency average. */
const LATENCY_EWMA_WEIGHT = 0.3;

/** Load-balanced RPC backends trail the one that answered `/status` by a block or two while a new block propagates. */
const TIP_RACE_WINDOW_BLOCKS = 2;

const MAX_TIP_RACE_WAITS_PER_NODE = 3;

/** A node still behind the tip after this many requests in a row is stuck rather than racing, so it is benched like any failing node. */
const MAX_BEHIND_TIP_REQUESTS_BEFORE_BENCH = 3;

const MAX_ERROR_DETAIL_LENGTH = 300;

const THROTTLING_STATUSES = new Set([429, 503]);

const HEIGHT_NOT_YET_AVAILABLE_PATTERNS = [
  /must be less than or equal to the current blockchain height/i,
  /could not find results for height/i,
  /is not available/i,
  /height in the future/i
];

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

interface RpcRequest<T> extends RpcRequestOptions {
  validate?: (result: T) => void;
  height?: number;
}

@singleton()
export class RpcClientPool {
  readonly #nodes: RpcNodeState[];
  readonly #timeoutMs: number;
  readonly #cooldownMs: number;
  readonly #tipRaceRetryMs: number;
  /**
   * AbortSignal.timeout only bounds the whole request. undici's default connect timeout is 10s and is
   * independent of that signal, which is too short for a loaded archival node.
   */
  readonly #dispatcher: Agent;
  readonly #logger: LoggerService;
  #knownTipHeight = 0;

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
      consecutiveFailures: 0,
      consecutiveBehindTip: 0,
      latencyEwmaMs: null
    }));
    this.#timeoutMs = config.RPC_TIMEOUT_MS;
    this.#cooldownMs = config.RPC_NODE_COOLDOWN_MS;
    this.#tipRaceRetryMs = config.RPC_TIP_RACE_RETRY_MS;
    this.#dispatcher = new Agent({ connectTimeout: this.#timeoutMs, headersTimeout: this.#timeoutMs, bodyTimeout: this.#timeoutMs });
    this.#logger = logger;
    this.#logger.setContext("RPC_POOL");
  }

  async getStatus(): Promise<RpcStatusResult> {
    const status = await this.#get<RpcStatusResult>("/status");
    this.#recordTip(parseInt(status.sync_info.latest_block_height));
    return status;
  }

  async getTipHeight(): Promise<number> {
    const status = await this.getStatus();
    return parseInt(status.sync_info.latest_block_height);
  }

  async getBlock(height: number): Promise<RpcBlockResult> {
    return (await this.getSourcedBlock(height)).result;
  }

  async getSourcedBlock(height: number, options: RpcRequestOptions = {}): Promise<RpcSourced<RpcBlockResult>> {
    return await this.#getSourced<RpcBlockResult>(`/block?height=${height}`, { ...options, height });
  }

  async getBlockResults(height: number, options: RpcRequestOptions = {}): Promise<RpcBlockResultsResult> {
    return (await this.#getSourced<RpcBlockResultsResult>(`/block_results?height=${height}`, { ...options, height })).result;
  }

  async getGenesisChunk(chunk: number): Promise<RpcGenesisChunkResult> {
    return await this.#get<RpcGenesisChunkResult>(`/genesis_chunked?chunk=${chunk}`);
  }

  /**
   * Runs an ABCI query against historical state at `height`. Reconciliation reads bank balances at the
   * indexer's checkpoint height (not the moving tip), which requires an unpruned node — sandbox is archival.
   */
  async abciQuery(path: string, dataHex: string, height: number): Promise<RpcAbciQueryResult["response"]> {
    return await this.#queryAbci(path, dataHex, height, () => false);
  }

  /** Runs an ABCI query for something that may not exist: `absentCode` is the chain's own answer that it does not, which every healthy node gives alike. */
  async abciLookup(path: string, dataHex: string, height: number, absentCode: number): Promise<string | null> {
    const response = await this.#queryAbci(path, dataHex, height, code => code === absentCode);
    return response.code ? null : response.value;
  }

  async #queryAbci(path: string, dataHex: string, height: number, isAnswer: (code: number) => boolean): Promise<RpcAbciQueryResult["response"]> {
    const result = await this.#get<RpcAbciQueryResult>(`/abci_query?path=${encodeURIComponent(`"${path}"`)}&data=0x${dataHex}&height=${height}&prove=false`, {
      height,
      validate: result => {
        if (result.response.code && !isAnswer(result.response.code)) {
          throw new Error(`abci_query ${path} failed at height ${height}: ${result.response.log ?? `code ${result.response.code}`}`);
        }
      }
    });

    return result.response;
  }

  /**
   * A `validate` failure is treated like a transport failure so the failover loop tries the next node: a pruned
   * node answering HTTP 200 with a non-zero ABCI code (e.g. "height not available") must fail over to an archival one.
   */
  async #get<T>(path: string, request: RpcRequest<T> = {}): Promise<T> {
    return (await this.#getSourced(path, request)).result;
  }

  async #getSourced<T>(path: string, request: RpcRequest<T>): Promise<RpcSourced<T>> {
    const errors: unknown[] = [];
    const eligible = this.#nodes.filter(node => node.name !== request.excludeNode);

    if (eligible.length === 0) {
      throw new NoOtherRpcNodeError(`No RPC node other than ${request.excludeNode} is configured for ${path}`);
    }

    for (const node of this.#candidates(eligible)) {
      try {
        return await this.#requestWaitingOutTipRace(node, path, request);
      } catch (error) {
        errors.push(error);
        this.#recordFailure(node, path, error, request.height);
      }
    }

    throw new AggregateError(errors, `All RPC nodes failed for ${path}`);
  }

  async #requestWaitingOutTipRace<T>(node: RpcNodeState, path: string, request: RpcRequest<T>): Promise<RpcSourced<T>> {
    for (let waits = 0; ; waits++) {
      try {
        return await this.#requestFromNode(node, path, request.validate);
      } catch (error) {
        if (waits === MAX_TIP_RACE_WAITS_PER_NODE || !this.#isTipRace(error, request.height)) {
          throw error;
        }
        this.#logger.debug({ event: "RPC_HEIGHT_NOT_YET_AVAILABLE", node: node.name, path, waitMs: this.#tipRaceRetryMs });
        await delay(this.#tipRaceRetryMs);
      }
    }
  }

  async #requestFromNode<T>(node: RpcNodeState, path: string, validate: ((result: T) => void) | undefined): Promise<RpcSourced<T>> {
    node.inFlight++;
    const startedAt = Date.now();
    try {
      const result = await this.#fetchFromNode<T>(node.endpoint, path);
      validate?.(result);
      recordLatency(node, Date.now() - startedAt);
      node.unhealthyUntil = 0;
      node.consecutiveFailures = 0;
      node.consecutiveBehindTip = 0;
      return { result, node: node.name };
    } finally {
      node.inFlight--;
    }
  }

  async #fetchFromNode<T>(endpoint: string, path: string): Promise<T> {
    const response = await fetch(`${endpoint}${path}`, { signal: AbortSignal.timeout(this.#timeoutMs), dispatcher: this.#dispatcher } as RequestInit);

    if (!response.ok) {
      throw new RpcResponseError(response.status, await readErrorDetail(response), retryAfterMs(response));
    }

    const envelope = (await response.json()) as RpcEnvelope<T>;

    if (envelope.error || envelope.result === undefined) {
      throw new Error(`RPC returned an error payload: ${JSON.stringify(envelope.error ?? "empty result")}`);
    }

    return envelope.result;
  }

  #recordTip(height: number): void {
    if (Number.isSafeInteger(height) && height > this.#knownTipHeight) {
      this.#knownTipHeight = height;
    }
  }

  #isTipRace(error: unknown, height: number | undefined): boolean {
    if (height === undefined || this.#knownTipHeight === 0 || Math.abs(height - this.#knownTipHeight) > TIP_RACE_WINDOW_BLOCKS) {
      return false;
    }
    const message = error instanceof Error ? error.message : String(error);
    return HEIGHT_NOT_YET_AVAILABLE_PATTERNS.some(pattern => pattern.test(message));
  }

  #recordFailure(node: RpcNodeState, path: string, error: unknown, height: number | undefined): void {
    if (this.#isTipRace(error, height)) {
      node.consecutiveBehindTip++;
      this.#logger.info({ event: "RPC_NODE_BEHIND_TIP", node: node.name, path, knownTipHeight: this.#knownTipHeight, error });
      if (node.consecutiveBehindTip < MAX_BEHIND_TIP_REQUESTS_BEFORE_BENCH) {
        return;
      }
      node.consecutiveBehindTip = 0;
    }

    if (error instanceof RpcResponseError && error.retryAfterMs !== null) {
      const cooldownMs = Math.min(error.retryAfterMs, this.#maxCooldownMs());
      node.unhealthyUntil = Date.now() + cooldownMs;
      this.#logger.warn({ event: "RPC_NODE_THROTTLED", node: node.name, path, status: error.status, cooldownMs });
      return;
    }

    node.consecutiveFailures++;
    const cooldownMs = Math.min(this.#cooldownMs * 2 ** (node.consecutiveFailures - 1), this.#maxCooldownMs());
    node.unhealthyUntil = Date.now() + cooldownMs;
    this.#logger.warn({ event: "RPC_NODE_FAILED", node: node.name, path, consecutiveFailures: node.consecutiveFailures, cooldownMs, error });
  }

  #maxCooldownMs(): number {
    return Math.max(this.#cooldownMs, MAX_NODE_COOLDOWN_MS);
  }

  #candidates(eligible: RpcNodeState[]): RpcNodeState[] {
    const now = Date.now();
    const healthy = eligible.filter(node => node.unhealthyUntil <= now);
    const pool = healthy.length > 0 ? healthy : eligible;
    return [...pool].sort((a, b) => expectedWaitMs(a) - expectedWaitMs(b) || a.inFlight - b.inFlight);
  }
}

/** Raised when a request has to come from a node other than the excluded one and the pool has no other node at all. */
export class NoOtherRpcNodeError extends Error {}

class RpcResponseError extends Error {
  constructor(
    readonly status: number,
    detail: string,
    readonly retryAfterMs: number | null
  ) {
    super(detail ? `RPC responded with status ${status}: ${detail}` : `RPC responded with status ${status}`);
  }
}

/** A node not measured yet is expected to answer at once, so every node gets a latency sample before the fastest takes the traffic. */
function expectedWaitMs(node: RpcNodeState): number {
  return (node.latencyEwmaMs ?? 0) * (node.inFlight + 1);
}

function recordLatency(node: RpcNodeState, latencyMs: number): void {
  node.latencyEwmaMs = node.latencyEwmaMs === null ? latencyMs : node.latencyEwmaMs + LATENCY_EWMA_WEIGHT * (latencyMs - node.latencyEwmaMs);
}

async function readErrorDetail(response: Response): Promise<string> {
  const body = await response.text().catch(() => "");
  return (rpcErrorText(body) ?? body).slice(0, MAX_ERROR_DETAIL_LENGTH);
}

function rpcErrorText(body: string): string | undefined {
  try {
    const { error } = JSON.parse(body) as { error?: { data?: unknown; message?: unknown } };
    const text = error?.data ?? error?.message;
    return text === undefined ? undefined : String(text);
  } catch {
    return undefined;
  }
}

function retryAfterMs(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (!THROTTLING_STATUSES.has(response.status) || !header) {
    return null;
  }
  if (/^\d+$/.test(header)) {
    return Number(header) * 1_000;
  }
  const retryAt = Date.parse(header);
  return Number.isNaN(retryAt) ? null : Math.max(0, retryAt - Date.now());
}

/** Two endpoints on one host (say, behind different tokens) get the endpoint's position appended, so excluding one never excludes the other. */
function nodeNames(endpoints: string[]): string[] {
  const hosts = endpoints.map((endpoint, index) => (URL.canParse(endpoint) && new URL(endpoint).host) || `node-${index}`);
  return hosts.map((host, index) => (hosts.indexOf(host) === hosts.lastIndexOf(host) ? host : `${host}#${index}`));
}
