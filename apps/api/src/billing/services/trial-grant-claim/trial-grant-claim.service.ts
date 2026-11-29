import { addMilliseconds, addMinutes, isAfter } from "date-fns";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { type UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { isUnknownTxOutcome } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";

export const TRIAL_GRANT_IN_FLIGHT_ERROR_CODE = "trial_grant_in_flight";

export const TRIAL_GRANT_CLAIM_LAPSED_ERROR_CODE = "trial_grant_claim_lapsed";

/** Clock-skew slack on a bound that holds only while TX_SIGNER_REQUEST_TIMEOUT_MS stays above tx-signer's SIGN_AND_BROADCAST_DEADLINE_MS, which every attempt it signs expires within. */
const LANDING_MARGIN_IN_MIN = 1;

export interface TrialGrantClaim {
  walletId: UserWalletOutput["id"];
  claimedAt: Date;
}

type ClaimableWallet = Pick<UserWalletOutput, "id" | "trialGrantClaimedAt">;

/** Marks a wallet while its trial grants are sent to the chain outside any transaction, so nothing else grants to it or activates it until they have landed or can no longer land. */
@singleton()
export class TrialGrantClaimService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly userWalletRepository: UserWalletRepository,
    private readonly billingConfigService: BillingConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: TrialGrantClaimService.name });
  }

  /** Expects the wallet row locked and checked with {@link assertNoGrantInFlight}, so two activations never both hold a claim. */
  async claim(lockedWallet: ClaimableWallet): Promise<TrialGrantClaim> {
    const claimedAt = new Date();
    await this.userWalletRepository.unscoped("wallet-provisioning").updateById(lockedWallet.id, { trialGrantClaimedAt: claimedAt });

    return { walletId: lockedWallet.id, claimedAt };
  }

  assertNoGrantInFlight(wallet: ClaimableWallet): void {
    if (!this.#isGrantInFlight(wallet)) return;

    throw createError(409, "This wallet's trial is still being set up, please retry shortly", { errorCode: TRIAL_GRANT_IN_FLIGHT_ERROR_CODE });
  }

  /** A claim that lapsed counts as lost even when nobody took it over, because a payment or a wipe was free to act on the wallet from then on. */
  assertHeld(lockedWallet: ClaimableWallet, claim: TrialGrantClaim): void {
    const isSameClaim = lockedWallet.trialGrantClaimedAt?.getTime() === claim.claimedAt.getTime();
    if (isSameClaim && this.#isGrantInFlight(lockedWallet)) return;

    throw createError(409, "The trial grant took too long to save, so it is set up again", { errorCode: TRIAL_GRANT_CLAIM_LAPSED_ERROR_CODE });
  }

  /** Only a failure that proves no grant is still on its way frees the wallet at once; one the signer could not decide leaves the claim to lapse. */
  async releaseAfterFailedGrant(claim: TrialGrantClaim, error: unknown): Promise<void> {
    if (!isUnknownTxOutcome(error)) return await this.release(claim);

    this.#logger.error({ event: "TRIAL_GRANT_UNDECIDED", walletId: claim.walletId, claimedAt: claim.claimedAt, txHash: error.txHash });
  }

  /** A failed release is logged rather than thrown, since the claim lapses by itself and the caller is already reporting the failure that led here. */
  async release(claim: TrialGrantClaim): Promise<void> {
    try {
      await this.userWalletRepository.unscoped("wallet-provisioning").releaseTrialGrantClaim(claim.walletId, claim.claimedAt);
    } catch (error) {
      this.#logger.error({ event: "TRIAL_GRANT_CLAIM_RELEASE_FAILED", walletId: claim.walletId, claimedAt: claim.claimedAt, error });
    }
  }

  #isGrantInFlight({ trialGrantClaimedAt }: ClaimableWallet): boolean {
    if (!trialGrantClaimedAt) return false;

    const landingDeadline = addMinutes(
      addMilliseconds(trialGrantClaimedAt, this.billingConfigService.get("TX_SIGNER_REQUEST_TIMEOUT_MS")),
      LANDING_MARGIN_IN_MIN
    );

    return !isAfter(new Date(), landingDeadline);
  }
}
