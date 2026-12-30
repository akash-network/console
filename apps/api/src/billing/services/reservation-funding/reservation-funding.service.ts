import { addMilliseconds, addMinutes, isAfter } from "date-fns";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import { type ReservationFundingOutput, ReservationFundingRepository } from "@src/billing/repositories/reservation-funding/reservation-funding.repository";
import { AllowanceHoldService } from "@src/billing/services/allowance-hold/allowance-hold.service";
import { BalancesService } from "@src/billing/services/balances/balances.service";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { DeploymentAllowanceService } from "@src/billing/services/deployment-allowance/deployment-allowance.service";
import { isUnknownTxOutcome } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { ManagedUserWalletService } from "@src/billing/services/managed-user-wallet/managed-user-wallet.service";
import { WalletInitializerService } from "@src/billing/services/wallet-initializer/wallet-initializer.service";
import { TxPresenceService } from "@src/chain/services/tx-presence/tx-presence.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { COSMOS_TX_CODE_OK } from "@src/utils/constants";

/** Past the signer's request timeout an unordered grant can no longer land; the margin is for a chain endpoint that has not caught up yet. */
const LANDING_MARGIN_IN_MIN = 10;

/** The deployment grant counts micro-dollars, the funding counts cents. */
const GRANT_UNITS_PER_CENT = 10_000;

export interface ReservationFundingRequest {
  reservationId: string;
  stripeInvoiceId: string;
  amountCents: number;
  fundedBy: string;
}

/** Grants a reservation's wallet one billed month from the funding wallet, once per invoice however often it is asked. */
@singleton()
export class ReservationFundingService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly reservationRepository: ReservationRepository,
    private readonly reservationFundingRepository: ReservationFundingRepository,
    private readonly walletInitializerService: WalletInitializerService,
    private readonly balancesService: BalancesService,
    private readonly managedUserWalletService: ManagedUserWalletService,
    private readonly managedSignerService: ManagedSignerService,
    private readonly txPresenceService: TxPresenceService,
    private readonly deploymentAllowanceService: DeploymentAllowanceService,
    private readonly allowanceHoldService: AllowanceHoldService,
    private readonly billingConfigService: BillingConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: ReservationFundingService.name });
  }

  async list(reservationId: string): Promise<ReservationFundingOutput[]> {
    await this.#reservationOf(reservationId);

    return await this.reservationFundingRepository.listByReservationId(reservationId);
  }

  async fund(request: ReservationFundingRequest): Promise<ReservationFundingOutput> {
    const reservation = await this.#reservationOf(request.reservationId);
    const earlier = await this.#earlierFundingOf({ ...request, reservationId: reservation.id });
    const wallet = await this.walletInitializerService.ensureReservationWallet(reservation);

    if (earlier) {
      await this.#resumeFeeAllowance(wallet);
      await this.walletInitializerService.activateReservationWallet(wallet.id);
      return earlier;
    }

    const { funding, tx } = await this.allowanceHoldService.whileGranting(wallet.id, async settledAt => {
      const funding = await this.reservationFundingRepository.createPending({
        reservationId: reservation.id,
        stripeInvoiceId: request.stripeInvoiceId,
        address: wallet.address,
        amountCents: request.amountCents,
        fundedBy: request.fundedBy
      });

      if (!funding) {
        throw createError(409, "This invoice is being funded by another request");
      }

      const read = await this.#readLimit(funding, wallet, settledAt);

      return { funding, tx: await this.#grant(funding, { id: wallet.id, address: wallet.address }, read) };
    });

    if (tx && tx.code !== COSMOS_TX_CODE_OK) {
      await this.reservationFundingRepository.deletePending(funding.id);
      throw createError(502, "The chain refused the reservation's grant", { txHash: tx.hash });
    }

    const landed = await this.reservationFundingRepository.markLanded(funding.id, tx?.hash);
    await this.#grantFeeAllowance(wallet);
    await this.walletInitializerService.activateReservationWallet(wallet.id);

    this.logger.info({
      event: "RESERVATION_FUNDED",
      reservationId: reservation.id,
      organizationId: reservation.organizationId,
      walletId: wallet.id,
      stripeInvoiceId: request.stripeInvoiceId,
      amountCents: request.amountCents,
      fundedBy: request.fundedBy,
      txHash: landed.txHash
    });

    return landed;
  }

  /** The wallet signs its own leases, so it needs a fee allowance next to the deployment grant. */
  async #grantFeeAllowance(wallet: { id: number; address: string }) {
    const tx = await this.managedUserWalletService.authorizeFeeSpendingOnly(this.managedSignerService, {
      address: wallet.address,
      derivationIndex: wallet.id,
      limit: this.billingConfigService.get("FEE_ALLOWANCE_REFILL_AMOUNT")
    });

    if (tx.code !== COSMOS_TX_CODE_OK) {
      throw createError(502, "The chain refused the reservation wallet's fee allowance; funding the invoice again resumes it", { txHash: tx.hash });
    }
  }

  /** A month already granted may have stopped before its fee allowance, so a repeated request finishes that step. */
  async #resumeFeeAllowance(wallet: { id: number; address: string }) {
    if (await this.managedUserWalletService.hasFeeAllowanceFromFundingWallet(wallet.address)) return;

    await this.#grantFeeAllowance(wallet);
  }

  async #reservationOf(reservationId: string) {
    const reservation = await this.reservationRepository.findById(reservationId);
    if (!reservation) throw createError(404, "Reservation not found");

    return reservation;
  }

  /** A landed funding answers a repeated request; a pending one is settled by its hash first, and blocks while it may still land. */
  async #earlierFundingOf(request: ReservationFundingRequest): Promise<ReservationFundingOutput | undefined> {
    const funding = await this.reservationFundingRepository.findByInvoiceId(request.stripeInvoiceId);
    if (!funding) return undefined;

    if (funding.reservationId !== request.reservationId) {
      throw createError(409, "This invoice already funded another reservation");
    }

    if (funding.status === "landed") return funding;

    const outcome = await this.#outcomeOf(funding);
    switch (outcome) {
      case "landed":
        return await this.reservationFundingRepository.markLanded(funding.id, funding.txHash);
      case "undecided":
        this.logger.error({ event: "RESERVATION_FUNDING_UNDECIDED", fundingId: funding.id, txHash: funding.txHash, pendingSince: funding.createdAt });
        throw createError(503, "The month's grant may still be landing, so it is not granted again until its outcome is known");
      case "not_landed":
        await this.reservationFundingRepository.deletePending(funding.id);
        return undefined;
      default: {
        const unhandled: never = outcome;
        throw new Error(`Unknown funding outcome ${String(unhandled)}`);
      }
    }
  }

  async #readLimit(funding: ReservationFundingOutput, wallet: { address: string }, settledAt: Date | undefined) {
    try {
      return await this.balancesService.retrieveDeploymentLimitAtLatestHeight(wallet, { settledAt });
    } catch (error) {
      await this.reservationFundingRepository.deletePending(funding.id);
      throw error;
    }
  }

  /** Only a failure that proves nothing landed releases the invoice for another attempt; one the signer could not decide keeps it pending. */
  async #grant(funding: ReservationFundingOutput, wallet: { id: number; address: string }, read: { limit: number; height: number }) {
    const sentAt = new Date().toISOString();
    const watch = (txHash: string) => this.deploymentAllowanceService.watch(wallet, { txHash, readHeight: read.height, readLimit: read.limit, sentAt });

    let tx: Awaited<ReturnType<ManagedUserWalletService["authorizeDeploymentSpendingOnly"]>>;
    try {
      const limit = read.limit + funding.amountCents * GRANT_UNITS_PER_CENT;
      if (!Number.isSafeInteger(limit)) throw createError(422, "The month's grant would exceed the largest limit the wallet can hold exactly");

      tx = await this.managedUserWalletService.authorizeDeploymentSpendingOnly(this.managedSignerService, {
        address: wallet.address,
        derivationIndex: wallet.id,
        limit
      });
    } catch (error) {
      if (!isUnknownTxOutcome(error)) {
        await this.reservationFundingRepository.deletePending(funding.id);
      } else if (error.txHash) {
        await this.#keepUndecidedHash(funding.id, error.txHash);
        await watch(error.txHash);
      }

      throw error;
    }

    if (tx?.code === COSMOS_TX_CODE_OK) {
      await this.reservationFundingRepository.attachTxHash(funding.id, tx.hash);
      await watch(tx.hash);
    }

    return tx;
  }

  /** Never throws, so the caller still learns the grant may land and keeps the wallet held until it cannot. */
  async #keepUndecidedHash(fundingId: string, txHash: string): Promise<void> {
    try {
      await this.reservationFundingRepository.attachTxHash(fundingId, txHash);
    } catch (error) {
      this.logger.error({ event: "RESERVATION_FUNDING_HASH_NOT_KEPT", fundingId, txHash, error });
    }
  }

  async #outcomeOf({ txHash, createdAt }: ReservationFundingOutput): Promise<"landed" | "not_landed" | "undecided"> {
    if (!txHash) return "undecided";

    const tx = await this.txPresenceService.findTx(txHash);
    if (tx) return tx.code === COSMOS_TX_CODE_OK ? "landed" : "not_landed";

    const deadline = addMinutes(addMilliseconds(createdAt, this.billingConfigService.get("TX_SIGNER_REQUEST_TIMEOUT_MS")), LANDING_MARGIN_IN_MIN);

    return isAfter(new Date(), deadline) ? "not_landed" : "undecided";
  }
}
