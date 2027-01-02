import { minutesToMilliseconds, secondsToMilliseconds } from "date-fns";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import type { AllowanceHoldKind } from "@src/billing/model-schemas/allowance-hold/allowance-hold.schema";
import { AllowanceHoldRepository } from "@src/billing/repositories/allowance-hold/allowance-hold.repository";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { isUnknownTxOutcome } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";

export const ALLOWANCE_CHANGE_IN_PROGRESS_ERROR_CODE = "allowance_change_in_progress";

/** Covers the allowance read ahead of the signer's request, which waits up to a minute for a recent enough block. */
const HOLD_MARGIN_MS = minutesToMilliseconds(2);

/** Kept below the ingress timeout, since a deployment create waits this long inside its request. */
export const MAX_DEPOSIT_WAIT_MS = secondsToMilliseconds(30);

export const POLL_INTERVAL_MS = 500;

/** Keeps a grant's hold alive past the last deposit it waits for, which may expire as late as the wait itself ends. */
export const GRANT_WAIT_SLACK_MS = secondsToMilliseconds(30);

/** Keeps a wallet's deposits out while a grant is computed and landed, since a grant sets an absolute limit and erases any deposit it did not see. */
@singleton()
export class AllowanceHoldService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly allowanceHoldRepository: AllowanceHoldRepository,
    private readonly billingConfigService: BillingConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: AllowanceHoldService.name });
  }

  /** Deposits of one wallet run side by side, since the chain subtracts each from the allowance on its own. */
  async whileDepositing<T>(walletId: number, deposit: () => Promise<T>): Promise<T> {
    const holdId = await this.#acquire(walletId, "deposit", { ttlMs: this.#holdMs, maxWaitMs: MAX_DEPOSIT_WAIT_MS });

    return await this.#runUnder(holdId, walletId, deposit);
  }

  /** `grant` must read the allowance at a block later than `settledAt`, because a node lagging behind it may not show the change that settled then. */
  async whileGranting<T>(walletId: number, grant: (settledAt: Date | undefined) => Promise<T>): Promise<T> {
    const holdId = await this.#acquire(walletId, "grant", { ttlMs: this.#holdMs + GRANT_WAIT_SLACK_MS, maxWaitMs: this.#holdMs });

    return await this.#runUnder(holdId, walletId, async () => {
      await this.#waitUntil(async () => !(await this.allowanceHoldRepository.hasActiveDeposit(walletId)), this.#holdMs);
      if (!(await this.allowanceHoldRepository.extend({ id: holdId, walletId, ttlMs: this.#holdMs }))) throw this.#changeInProgressError();

      return await grant(await this.allowanceHoldRepository.findLastSettledAt(walletId, { except: holdId }));
    });
  }

  get #holdMs(): number {
    return this.billingConfigService.get("TX_SIGNER_REQUEST_TIMEOUT_MS") + HOLD_MARGIN_MS;
  }

  async #acquire(walletId: number, kind: AllowanceHoldKind, { ttlMs, maxWaitMs }: { ttlMs: number; maxWaitMs: number }): Promise<string> {
    return await this.#waitUntil(() => this.allowanceHoldRepository.acquire({ walletId, kind, ttlMs }), maxWaitMs);
  }

  /** A transaction that may still land keeps its hold until it expires, by when the chain has settled it. */
  async #runUnder<T>(holdId: string, walletId: number, run: () => Promise<T>): Promise<T> {
    try {
      const result = await run();
      await this.#release(holdId, walletId);

      return result;
    } catch (error) {
      if (!isUnknownTxOutcome(error)) await this.#release(holdId, walletId);

      throw error;
    }
  }

  /** Never throws, since the transaction has settled by now and an unreleased hold expires by itself. */
  async #release(holdId: string, walletId: number): Promise<void> {
    try {
      await this.allowanceHoldRepository.release(holdId);
    } catch (error) {
      this.#logger.error({ event: "ALLOWANCE_HOLD_RELEASE_FAILED", walletId, holdId, error });
    }
  }

  async #waitUntil<T>(attempt: () => Promise<T | undefined | false>, maxWaitMs: number): Promise<T> {
    const deadline = Date.now() + maxWaitMs;

    for (;;) {
      const result = await attempt();
      if (result) return result;

      if (Date.now() >= deadline) throw this.#changeInProgressError();

      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  #changeInProgressError() {
    return createError(503, "Your credits are being updated, so this can't go through yet. Try again in a moment.", {
      errorCode: ALLOWANCE_CHANGE_IN_PROGRESS_ERROR_CODE
    });
  }
}
