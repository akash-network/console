import { TxBody, TxRaw } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { withSpan } from "@akashnetwork/instrumentation";
import type { LoggerService } from "@akashnetwork/logging";
import { createOtelLogger } from "@akashnetwork/logging/otel";
import { sha256 } from "@cosmjs/crypto";
import { toHex } from "@cosmjs/encoding";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { BroadcastTxError, type IndexedTx } from "@cosmjs/stargate";
import { ConstantBackoff, Policy, retry } from "cockatiel";

import type { AppConfigService } from "@src/services/app-config/app-config.service";
import { isRetriableTransportError } from "../retriable-transport-error/retriable-transport-error";
import type { SigningStargateWithUnorderedSupportClient } from "../signing-stargate-client-factory/signing-stargate-client.factory";
import { simulateBudgetMs } from "../signing-stargate-client-factory/signing-stargate-client.factory";
import { TxNotIncludedError, TxOutcomeUnknownError } from "./tx-outcome.error";

export interface SignAndBroadcastOptions {
  fee?: {
    granter: string;
  };
}

/** Interval between tx-recovery polls. Kept below Akash's ~6s block time so several polls land within each block window. */
const TX_RECOVERY_POLL_INTERVAL_MS = 2_000;

/** Two ~6s blocks, by which a tx the node accepted has normally landed, so a shorter gap re-sends txs that are merely waiting their turn. */
const UNSEEN_TX_RESEND_INTERVAL_MS = 12_000;

/**
 * How far past the tx TTL to keep polling. `getTx` runs a `tx_search`, which only returns a tx once it is committed AND
 * written to the node's tx index, and that index lags block commit — so we poll a bit beyond the TTL to still catch a tx
 * that landed right at the deadline.
 */
const TX_RECOVERY_WINDOW_FACTOR = 1.2;

/**
 * How many times a tx that lands out of gas, or expires without being included, is re-signed and rebroadcast. Gas for
 * some messages (e.g. an escrow deposit settling accrued rent) grows with the block height they land in, so simulation
 * structurally under-counts and the first attempt can land short. Each retry learns the actual on-chain `gasUsed`, so the
 * limit climbs monotonically and converges within a couple of attempts. An expired tx can never land, so a fresh one is
 * safe to send, and the signing deadline usually allows only one.
 */
const RE_SIGN_LIMIT = 3;

/** What an attempt can spend before polling even starts: a gas estimation that exhausts its retries, then one broadcast. */
function attemptOverheadMs(rpcRequestTimeoutMs: number): number {
  return simulateBudgetMs(rpcRequestTimeoutMs) + rpcRequestTimeoutMs;
}

/** The shortest deadline that still lets one attempt outlast a tx's TTL, below which every missing tx reports undecided instead of a definite outcome. */
export function minSignAndBroadcastDeadlineMs(ttlMs: number, rpcRequestTimeoutMs: number): number {
  return Math.ceil(ttlMs * TX_RECOVERY_WINDOW_FACTOR) + attemptOverheadMs(rpcRequestTimeoutMs);
}

/** Cosmos SDK `ErrOutOfGas` code (root `sdk` codespace). */
const OUT_OF_GAS_CODE = 11;

/** Told the hash of each transaction once it is signed and before it is sent, so the record exists even when the send is never answered. */
export type SignedTxRecorder = (txHash: string) => Promise<void>;

export class SigningClientService {
  readonly #client: SigningStargateWithUnorderedSupportClient;

  readonly #ttlMs: number;
  readonly #deadlineMs: number;
  readonly #attemptOverheadMs: number;

  readonly #gasRecoveryMultiplier: number;

  readonly #logger: LoggerService;

  readonly #recordSignedTx: SignedTxRecorder | undefined;

  constructor(
    client: SigningStargateWithUnorderedSupportClient,
    config: AppConfigService,
    loggerContext = SigningClientService.name,
    recordSignedTx?: SignedTxRecorder
  ) {
    this.#client = client;
    this.#recordSignedTx = recordSignedTx;
    this.#ttlMs = config.get("UNORDERED_TX_TTL_MS");
    this.#deadlineMs = config.get("SIGN_AND_BROADCAST_DEADLINE_MS");
    this.#attemptOverheadMs = attemptOverheadMs(config.get("RPC_REQUEST_TIMEOUT_MS"));
    this.#gasRecoveryMultiplier = config.get("GAS_RECOVERY_MULTIPLIER");
    this.#logger = createOtelLogger({ context: loggerContext });
  }

  /** Settles within `SIGN_AND_BROADCAST_DEADLINE_MS`, so the caller's own timeout is never what abandons a tx still in flight. */
  async signAndBroadcast(messages: readonly EncodeObject[], options?: SignAndBroadcastOptions): Promise<IndexedTx> {
    this.#logger.debug({
      event: "SIGN_AND_BROADCAST_BEGIN",
      messageTypes: messages.map(m => m.typeUrl),
      granter: options?.fee?.granter
    });

    const deadline = Date.now() + this.#deadlineMs;

    try {
      let prevResult: unknown;
      const tx = await this.#reSignExecutor(deadline).execute(async context => {
        const prevOutOfGasContext = this.#getOutOfGasContext(prevResult);
        let gas: number | undefined;

        if (prevResult instanceof TxNotIncludedError) {
          this.#logger.warn({ event: "SIGN_AND_BROADCAST_NOT_INCLUDED_RETRY", attempt: context.attempt, expiredTxHash: prevResult.data.txHash });
        }

        if (prevOutOfGasContext) {
          gas = this.#nextGasLimit(prevOutOfGasContext.gasUsed);
          this.#logger.warn({
            event: "SIGN_AND_BROADCAST_OUT_OF_GAS_RETRY",
            attempt: context.attempt,
            gasUsedInTx: prevOutOfGasContext.gasWanted,
            gasRequired: prevOutOfGasContext.gasUsed,
            nextGasLimit: gas
          });
        }

        try {
          const { broadcast, expiresAt } = await withSpan("SigningClientService.signAndBroadcast", async () => {
            const signedTx = await this.#client.signUnordered(messages, { granter: options?.fee?.granter, gas });
            return { broadcast: await this.#broadcast(signedTx), expiresAt: readExpiry(signedTx) };
          });

          const foundTx = (await this.#pollTx(broadcast, expiresAt, deadline)) ?? (await this.#settleUnseenTx(broadcast.txHash, expiresAt, deadline));

          prevResult = foundTx;
          return foundTx;
        } catch (error) {
          prevResult = error;
          throw error;
        }
      });

      this.#logger.debug({ event: "SIGN_AND_BROADCAST_SUCCESS", txHash: tx.hash, height: tx.height, code: tx.code });

      return tx;
    } catch (error) {
      this.#logger.debug({ event: "SIGN_AND_BROADCAST_ERROR", error });
      throw error;
    }
  }

  #reSignExecutor(deadline: number) {
    return retry(
      new Policy({
        errorFilter: error => this.#canReSignWithinBudget(error, deadline),
        resultFilter: result => this.#canReSignWithinBudget(result, deadline)
      }),
      {
        maxAttempts: RE_SIGN_LIMIT,
        backoff: new ConstantBackoff(0)
      }
    );
  }

  /** The chain refuses a tx only in a block whose header time is past its `timeoutTimestamp`, so a tx is not included once the node committed such a block without it. */
  async #settleUnseenTx(txHash: string, expiresAt: Date | undefined, deadline: number): Promise<IndexedTx> {
    const tx = expiresAt && (await this.#readTxOnceChainPasses(expiresAt, txHash, deadline));

    if (tx) return tx;

    if (tx === null) {
      this.#logger.error({ event: "SIGN_AND_BROADCAST_TX_NOT_INCLUDED", txHash, expiresAt });
      throw new TxNotIncludedError(txHash);
    }

    throw this.#undecidedOutcomeError(txHash, { expiresAt });
  }

  /** Undefined when the deadline comes before the node has committed a block past the expiry. */
  async #readTxOnceChainPasses(expiresAt: Date, txHash: string, deadline: number): Promise<IndexedTx | null | undefined> {
    try {
      while (new Date((await this.#client.getBlock()).header.time) <= expiresAt) {
        if (Date.now() + TX_RECOVERY_POLL_INTERVAL_MS > deadline) return undefined;

        await delay(TX_RECOVERY_POLL_INTERVAL_MS);
      }

      return await this.#client.getTx(txHash);
    } catch (error) {
      throw this.#undecidedOutcomeError(txHash, { error });
    }
  }

  /** Reported for every failure after the tx was broadcast, because a caller that retries one could pay for the same thing twice. */
  #undecidedOutcomeError(txHash: string, context: Record<string, unknown>): TxOutcomeUnknownError {
    this.#logger.error({ event: "SIGN_AND_BROADCAST_TX_OUTCOME_UNKNOWN", txHash, ...context });
    return new TxOutcomeUnknownError(txHash);
  }

  /**
   * Recognizes an out-of-gas outcome from either surface it can appear on and returns the on-chain gas figures, or
   * undefined when it isn't out of gas. A tx can run out of gas at CheckTx — `broadcastTxSync` rejects with a
   * {@link BroadcastTxError} whose log carries the gas — or at DeliverTx — the committed {@link IndexedTx} exposes
   * `gasUsed`/`gasWanted` directly. In both cases, corroborate the code with the physical signature of the abort (an
   * out-of-gas marker in the log and execution having consumed at least the whole limit) so a code 11 from a non-root
   * codespace can't false-positive a retry.
   */
  #getOutOfGasContext(outcome: unknown): OutOfGasInfo | undefined {
    if (outcome instanceof BroadcastTxError) {
      return outcome.code === OUT_OF_GAS_CODE ? parseOutOfGasLog(outcome.log) : undefined;
    }

    if (isIndexedTx(outcome) && outcome.code === OUT_OF_GAS_CODE && outcome.gasUsed >= outcome.gasWanted) {
      return { gasWanted: Number(outcome.gasWanted), gasUsed: Number(outcome.gasUsed) };
    }

    return undefined;
  }

  #canReSign(outcome: unknown): boolean {
    return outcome instanceof TxNotIncludedError || this.#getOutOfGasContext(outcome) !== undefined;
  }

  /** A retry that cannot outlast the new tx's TTL would trade the definite failure already in hand for an undecided one. */
  #canReSignWithinBudget(outcome: unknown, deadline: number): boolean {
    if (!this.#canReSign(outcome)) {
      return false;
    }

    const remainingMs = deadline - Date.now();

    if (remainingMs >= this.#ttlMs * TX_RECOVERY_WINDOW_FACTOR + this.#attemptOverheadMs) {
      return true;
    }

    this.#logger.warn({ event: "SIGN_AND_BROADCAST_RE_SIGN_BUDGET_EXHAUSTED", remainingMs });

    return false;
  }

  #nextGasLimit(gasUsed: number): number {
    return Math.ceil(gasUsed * this.#gasRecoveryMultiplier);
  }

  /** Only a {@link BroadcastTxError} proves the node refused the tx; any other failure here can carry an already-accepted tx. */
  async #broadcast(signedTx: TxRaw): Promise<Broadcast> {
    const txBytes = TxRaw.encode(signedTx).finish();
    const txHash = deriveTxHash(txBytes);
    await this.#recordBeforeSending(txHash);
    const sentAt = Date.now();

    try {
      return { txHash: await this.#client.broadcastTxSync(txBytes), txBytes, sentAt, isAnswered: true };
    } catch (error: unknown) {
      if (error instanceof BroadcastTxError) {
        throw error;
      }

      if (isAlreadyInCache(error)) {
        return { txHash, txBytes, sentAt, isAnswered: true };
      }

      if (isRetriableTransportError(error)) {
        this.#logger.warn({ event: "SIGN_AND_BROADCAST_BROADCAST_UNANSWERED", txHash, error });
        return { txHash, txBytes, sentAt, isAnswered: false };
      }

      throw this.#undecidedOutcomeError(txHash, { error });
    }
  }

  /** A record that cannot be written never holds a transaction back: whoever signs outside this signer does not ask it, so refusing here would only fail customers. */
  async #recordBeforeSending(txHash: string): Promise<void> {
    try {
      await this.#recordSignedTx?.(txHash);
    } catch (error) {
      this.#logger.error({ event: "SIGN_AND_BROADCAST_NOT_RECORDED", txHash, error });
    }
  }

  /** Stops on a wall clock rather than an attempt count, so a slow `getTx` spends the window instead of running the poll past the deadline. */
  async #pollTx(broadcast: Broadcast, expiresAt: Date | undefined, deadline: number): Promise<IndexedTx | null> {
    const hash = broadcast.txHash;

    if (Date.now() >= deadline) {
      throw this.#undecidedOutcomeError(hash, { reason: "no budget left to poll" });
    }

    const pollUntil = Math.min(deadline, Date.now() + this.#ttlMs * TX_RECOVERY_WINDOW_FACTOR);
    let delivery: Delivery = broadcast.isAnswered ? "held" : "unanswered";
    let lastSentAt = broadcast.sentAt;

    try {
      for (let attempt = 0; ; attempt++) {
        this.#logger.debug({ event: "TX_POLL_ATTEMPT", txHash: hash, attempt });

        const tx = await this.#client.getTx(hash);

        if (tx) {
          return tx;
        }

        if (Date.now() + TX_RECOVERY_POLL_INTERVAL_MS > pollUntil) {
          return null;
        }

        if (isResendDue(delivery, lastSentAt) && !hasExpired(expiresAt)) {
          lastSentAt = Date.now();
          delivery = await this.#resend(broadcast);
        }

        await delay(TX_RECOVERY_POLL_INTERVAL_MS);
      }
    } catch (error: unknown) {
      throw this.#undecidedOutcomeError(hash, { error });
    }
  }

  /** Safe to repeat because the chain executes a signed tx at most once. */
  async #resend({ txHash, txBytes }: Broadcast): Promise<Delivery> {
    try {
      await this.#client.broadcastTxSync(txBytes);
      this.#logger.info({ event: "SIGN_AND_BROADCAST_RESENT", txHash });
      return "held";
    } catch (error: unknown) {
      if (isAlreadyInCache(error)) {
        return "held";
      }

      if (isRetriableTransportError(error)) {
        this.#logger.warn({ event: "SIGN_AND_BROADCAST_RESEND_UNANSWERED", txHash, error });
        return "unanswered";
      }

      this.#logger.warn({ event: "SIGN_AND_BROADCAST_RESEND_REFUSED", txHash, error });
      return "refused";
    }
  }
}

type Delivery = "held" | "unanswered" | "refused";

function isResendDue(delivery: Delivery, lastSentAt: number): boolean {
  if (delivery === "unanswered") {
    return true;
  }

  return delivery === "held" && Date.now() - lastSentAt >= UNSEEN_TX_RESEND_INTERVAL_MS;
}

/** The poll window outlasts the expiry only to catch a lagging tx index, since the chain can no longer include a copy sent after it. */
function hasExpired(expiresAt: Date | undefined): boolean {
  return expiresAt !== undefined && Date.now() >= expiresAt.getTime();
}

function isAlreadyInCache(error: unknown): boolean {
  return error instanceof Error && error.message.toLowerCase().includes("tx already exists in cache");
}

/** Tendermint indexes a tx under the uppercase hex of its hash, which is also what a `broadcastTxSync` the node answered returns. */
function deriveTxHash(txBytes: Uint8Array): string {
  return toHex(sha256(txBytes)).toUpperCase();
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** The expiry the signed body actually carries, read back from the bytes broadcast rather than recomputed from a clock. */
function readExpiry(signedTx: TxRaw): Date | undefined {
  return TxBody.decode(signedTx.bodyBytes).timeoutTimestamp;
}

interface OutOfGasInfo {
  gasWanted: number;
  gasUsed: number;
}

interface Broadcast {
  txHash: string;
  txBytes: Uint8Array;
  sentAt: number;
  isAnswered: boolean;
}

function isIndexedTx(value: unknown): value is IndexedTx {
  return typeof value === "object" && value !== null && "gasUsed" in value && typeof (value as { gasUsed: unknown }).gasUsed === "bigint";
}

/** Explicit `ErrOutOfGas` marker the SDK writes into the abort log, used to corroborate the code before trusting the figures. */
const OUT_OF_GAS_LOG_MARKER = /out\s+of\s+gas/i;
const OUT_OF_GAS_LOG_PATTERN = /gasWanted:\s*(\d+),\s*gasUsed:\s*(\d+)/;
function parseOutOfGasLog(log: string | undefined): OutOfGasInfo | undefined {
  if (!log || !OUT_OF_GAS_LOG_MARKER.test(log)) {
    return undefined;
  }

  const match = OUT_OF_GAS_LOG_PATTERN.exec(log);
  if (!match) {
    return undefined;
  }

  const gasWanted = Number(match[1]);
  const gasUsed = Number(match[2]);

  // Only a genuine out-of-gas abort consumes at least the whole limit; anything short is a code 11 from another codespace.
  return gasUsed >= gasWanted ? { gasWanted, gasUsed } : undefined;
}
