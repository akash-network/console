import { AuthzHttpService, DeploymentHttpService, type FeeAllowance } from "@akashnetwork/http-sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { addMilliseconds, addMinutes } from "date-fns";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { type UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import { FundingWalletRepository } from "@src/billing/repositories/funding-wallet/funding-wallet.repository";
import {
  type UserWalletSeedMoveOutput,
  type UserWalletSeedMovePatch,
  UserWalletSeedMoveRepository
} from "@src/billing/repositories/user-wallet-seed-move/user-wallet-seed-move.repository";
import { BalancesService } from "@src/billing/services/balances/balances.service";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { DeploymentAllowanceService } from "@src/billing/services/deployment-allowance/deployment-allowance.service";
import { isUnknownTxOutcome } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import { FundingWalletRegistryService } from "@src/billing/services/funding-wallet-registry/funding-wallet-registry.service";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { ManagedUserWalletService } from "@src/billing/services/managed-user-wallet/managed-user-wallet.service";
import { RpcMessageService } from "@src/billing/services/rpc-message-service/rpc-message.service";
import { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { COSMOS_TX_CODE_OK } from "@src/utils/constants";

/** Clock-skew slack on the time something signed before the hold can still land, which holds only while TX_SIGNER_REQUEST_TIMEOUT_MS stays above tx-signer's SIGN_AND_BROADCAST_DEADLINE_MS. */
const SIGNED_BEFORE_HOLD_MARGIN_IN_MIN = 1;

/** A run waits on the signer at most three times (revoke, fee allowance, credit), each up to TX_SIGNER_REQUEST_TIMEOUT_MS, so a claim this many timeouts long outlives any run that can still send. */
const CLAIM_LENGTH_IN_SIGNER_TIMEOUTS = 4;

const FEE_DENOM = "uakt";

export type UserWalletSeedMoveOutcome = "moved" | "stayed" | "needs_review";

export type ReasonToStay = "has_no_address" | "is_on_current_seed" | "funding_wallet_is_draining" | "has_active_deployments";

type LeavingWallet = Pick<UserWalletOutput, "id" | "seedVersion"> & { address: string };

type MovedWallet = Pick<UserWalletOutput, "id"> & { address: string };

/** Moves one user wallet to the address the current seed gives it: the grants on the old address are removed before the address changes, so the balance never exists on both. */
@singleton()
export class UserWalletSeedMoveService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly userWalletRepository: UserWalletRepository,
    private readonly userWalletSeedMoveRepository: UserWalletSeedMoveRepository,
    private readonly fundingWalletRepository: FundingWalletRepository,
    private readonly fundingWalletRegistry: FundingWalletRegistryService,
    private readonly balancesService: BalancesService,
    private readonly authzHttpService: AuthzHttpService,
    private readonly deploymentHttpService: DeploymentHttpService,
    private readonly rpcMessageService: RpcMessageService,
    private readonly txManagerService: TxManagerService,
    private readonly managedSignerService: ManagedSignerService,
    private readonly managedUserWalletService: ManagedUserWalletService,
    private readonly deploymentAllowanceService: DeploymentAllowanceService,
    private readonly billingConfigService: BillingConfigService,
    private readonly coreConfigService: CoreConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: UserWalletSeedMoveService.name });
  }

  /** Safe to run again after any failure: it resumes from the move it saved, and never sends a credit it cannot prove was not sent before. */
  async moveToCurrentSeed(userWalletId: number): Promise<UserWalletSeedMoveOutcome> {
    const wallet = await this.userWalletRepository.findById(userWalletId);

    if (!wallet) return "stayed";

    const unsettled = await this.userWalletSeedMoveRepository.findUnsettledOf(wallet.id, this.#network);

    if (unsettled?.status === "failed") return "needs_review";

    const started = unsettled ?? (await this.#start(wallet));

    if (!started) return "stayed";

    const move = await this.userWalletSeedMoveRepository.claim(started.id, this.#claimSeconds);

    if (!move) throw createError(409, "Another run is moving this user wallet", { userWalletId });

    try {
      return await this.#resume(move);
    } finally {
      await this.userWalletSeedMoveRepository.release(move.id, move.claimedUntil);
    }
  }

  /** Anything signed for the wallet just before it was held can land until then, so no move may read its balance or its deployments earlier. */
  signedBeforeHoldLandsBy(heldSince: Date): Date {
    return addMinutes(addMilliseconds(heldSince, this.billingConfigService.get("TX_SIGNER_REQUEST_TIMEOUT_MS")), SIGNED_BEFORE_HOLD_MARGIN_IN_MIN);
  }

  get #network(): string {
    return this.coreConfigService.get("NETWORK");
  }

  get #currentSeedVersion(): string {
    return this.billingConfigService.get("DERIVATION_SEED_VERSION");
  }

  get #claimSeconds(): number {
    return Math.ceil((CLAIM_LENGTH_IN_SIGNER_TIMEOUTS * this.billingConfigService.get("TX_SIGNER_REQUEST_TIMEOUT_MS")) / 1000);
  }

  /** Ends with the wallet either recorded as moving or no longer held, so a move that cannot start leaves the wallet as it was. */
  async #start(wallet: UserWalletOutput): Promise<UserWalletSeedMoveOutput | undefined> {
    const leaving = this.#leavingWalletOf(wallet);

    if (!leaving) return await this.#endHoldNothingMovesUnder(wallet);

    await this.#holdUntilSignedBeforeHasLanded(leaving);

    let move: UserWalletSeedMoveOutput | undefined;

    try {
      const reasonToStay = await this.#findReasonToStay(leaving);
      move = reasonToStay ? this.#stay(leaving, reasonToStay) : await this.#record(leaving);

      return move;
    } finally {
      if (!move) await this.#endHoldUnlessMoving(leaving);
    }
  }

  #leavingWalletOf(wallet: UserWalletOutput): LeavingWallet | undefined {
    if (!wallet.address) return this.#stay(wallet, "has_no_address");
    if (wallet.seedVersion === this.#currentSeedVersion) return this.#stay(wallet, "is_on_current_seed");

    return { id: wallet.id, address: wallet.address, seedVersion: wallet.seedVersion };
  }

  #stay(wallet: Pick<UserWalletOutput, "id">, reason: ReasonToStay): undefined {
    this.#logger.info({ event: "USER_WALLET_SEED_MOVE_STAYED", userWalletId: wallet.id, reason });

    return undefined;
  }

  /** A wallet queued for a move it turns out not to need was held when it was queued, and nothing else would end that hold. */
  async #endHoldNothingMovesUnder(wallet: UserWalletOutput): Promise<undefined> {
    if (wallet.seedMoveHeldSince) await this.userWalletRepository.releaseSeedMoveHold(wallet.id);

    return undefined;
  }

  async #holdUntilSignedBeforeHasLanded(wallet: LeavingWallet): Promise<void> {
    const heldSince = await this.userWalletRepository.holdForSeedMove(wallet.id);

    if (!heldSince) throw createError(404, "The user wallet to hold is gone", { userWalletId: wallet.id });

    const landsBy = this.signedBeforeHoldLandsBy(heldSince);

    if (new Date() < landsBy) {
      throw createError(503, "Something signed before this user wallet was held can still land", { userWalletId: wallet.id, retryAt: landsBy.toISOString() });
    }
  }

  async #findReasonToStay(wallet: LeavingWallet): Promise<ReasonToStay | undefined> {
    if (await this.fundingWalletRepository.findDraining(this.#network)) return "funding_wallet_is_draining";

    const { deployments } = await this.deploymentHttpService.findAll({ owner: wallet.address, state: "active" });

    return deployments.length > 0 ? "has_active_deployments" : undefined;
  }

  /** Leaves the hold of a move another run recorded in the meantime, which is revoking under it. */
  async #endHoldUnlessMoving(wallet: LeavingWallet): Promise<void> {
    const recordedByAnotherRun = await this.userWalletSeedMoveRepository.findUnsettledOf(wallet.id, this.#network);

    if (!recordedByAnotherRun) await this.userWalletRepository.releaseSeedMoveHold(wallet.id);
  }

  async #record(wallet: LeavingWallet): Promise<UserWalletSeedMoveOutput> {
    const toSeedVersion = this.#currentSeedVersion;
    const granterAddress = await this.fundingWalletRegistry.getGranterAddressByWalletId(wallet.id);
    const [read, feeAllowance, toAddress] = await Promise.all([
      this.balancesService.retrieveDeploymentLimitAtLatestHeight(wallet, { granter: granterAddress }),
      this.authzHttpService.getFeeAllowanceForGranterAndGrantee(granterAddress, wallet.address),
      this.txManagerService.getDerivedWalletAddress(wallet.id, { walletVersion: toSeedVersion })
    ]);

    return await this.userWalletSeedMoveRepository.createUnlessStarted({
      userWalletId: wallet.id,
      network: this.#network,
      granterAddress,
      fromAddress: wallet.address,
      fromSeedVersion: wallet.seedVersion,
      toAddress,
      toSeedVersion,
      status: "revoking",
      readLimit: read.limit,
      readHeight: read.height,
      feeLimit: feeLimitOf(feeAllowance),
      feeExpiresAt: feeAllowance?.allowance.expiration ? new Date(feeAllowance.allowance.expiration) : null
    });
  }

  async #resume(move: UserWalletSeedMoveOutput): Promise<UserWalletSeedMoveOutcome> {
    if (move.status === "revoking") move = await this.#revoke(move);
    if (move.status === "revoked") return await this.#switchAndCredit(move);
    if (move.status === "crediting") move = await this.#flagForReview(move, "the credit on the new address was interrupted, so it may or may not be on chain");

    return move.status === "completed" ? "moved" : "needs_review";
  }

  /** Reads which grants are still there before each attempt, so a retry after a revoke that did land goes on instead of failing on a grant that is gone. */
  async #revoke(move: UserWalletSeedMoveOutput): Promise<UserWalletSeedMoveOutput> {
    const grant = { granter: move.granterAddress, grantee: move.fromAddress };
    const [hasDepositGrant, hasFeeAllowance] = await Promise.all([
      this.authzHttpService.hasDepositDeploymentGrant(grant.granter, grant.grantee),
      this.authzHttpService.hasFeeAllowance(grant.granter, grant.grantee)
    ]);
    const messages = [
      ...(hasDepositGrant ? [this.rpcMessageService.getRevokeDepositDeploymentGrantMsg(grant)] : []),
      ...(hasFeeAllowance ? [this.rpcMessageService.getRevokeAllowanceMsg(grant)] : [])
    ];

    if (messages.length === 0) return await this.#endRevokeWithNothingLeft(move);

    const sending = await this.#advance(move, { revokeSentAt: new Date(), revokeTxHash: null });
    const revokeTxHash = await this.#sendRevoke(sending, messages, move);

    return await this.#advance(sending, { status: "revoked", revokeTxHash });
  }

  /** Keeps a hash only while it names the one send that can have revoked: a send that provably did nothing puts the earlier record back, and a second undecided send leaves none, so that move is reviewed. */
  async #sendRevoke(
    sending: UserWalletSeedMoveOutput,
    messages: EncodeObject[],
    earlier: Pick<UserWalletSeedMoveOutput, "revokeSentAt" | "revokeTxHash">
  ): Promise<string> {
    try {
      const tx = await this.managedSignerService.executeFundingTx(messages);

      if (tx.code !== COSMOS_TX_CODE_OK) throw createError(502, "The chain refused to revoke the grants of the address being left", { txHash: tx.hash });

      return tx.hash;
    } catch (error) {
      if (!isUnknownTxOutcome(error)) await this.#advance(sending, { revokeSentAt: earlier.revokeSentAt, revokeTxHash: earlier.revokeTxHash });
      else if (error.txHash && !earlier.revokeSentAt) await this.#advance(sending, { revokeTxHash: error.txHash });

      throw error;
    }
  }

  /** Grants that were read but are gone without a revoke of ours ended some other way, so nothing is known to move: the wallet stays on its address and is no longer held. */
  async #endRevokeWithNothingLeft(move: UserWalletSeedMoveOutput): Promise<UserWalletSeedMoveOutput> {
    const hadNothing = move.readLimit === 0 && move.feeLimit === 0;

    if (hadNothing || move.revokeSentAt) return await this.#advance(move, { status: "revoked" });

    const flagged = await this.#flagForReview(
      move,
      "the grants read on the address being left were gone before a revoke was sent, so the wallet was not moved"
    );
    await this.userWalletRepository.releaseSeedMoveHold(move.userWalletId);

    return flagged;
  }

  async #switchAndCredit(move: UserWalletSeedMoveOutput): Promise<UserWalletSeedMoveOutcome> {
    if (!(await this.#isOnNewAddress(move))) {
      await this.#flagForReview(move, "the wallet was no longer on the address being left once its grants were revoked, so nothing was credited");

      return "needs_review";
    }

    return await this.#credit(move, { id: move.userWalletId, address: move.toAddress });
  }

  /** The switch applies only while the wallet is on the address being left, so a run repeating it after it was made reads the wallet instead. */
  async #isOnNewAddress(move: UserWalletSeedMoveOutput): Promise<boolean> {
    const isSwitched = await this.userWalletRepository.switchSeed(move.userWalletId, {
      fromAddress: move.fromAddress,
      address: move.toAddress,
      seedVersion: move.toSeedVersion
    });

    return isSwitched || (await this.userWalletRepository.findById(move.userWalletId))?.address === move.toAddress;
  }

  async #credit(move: UserWalletSeedMoveOutput, wallet: MovedWallet): Promise<UserWalletSeedMoveOutcome> {
    await this.#grantFeeAllowance(move, wallet);

    const credited = move.readLimit === 0 ? move : await this.#creditBalance(move, wallet);

    if (!credited) return "needs_review";

    if (credited.revokeTxHash && credited.revokeSentAt) {
      await this.deploymentAllowanceService.watch(wallet, {
        txHash: credited.revokeTxHash,
        readHeight: credited.readHeight,
        readLimit: credited.readLimit,
        sentAt: credited.revokeSentAt.toISOString(),
        granter: credited.granterAddress,
        grantee: credited.fromAddress
      });

      return await this.#complete(credited);
    }

    if (this.#hadNothingToRevoke(credited)) return await this.#complete(credited);

    await this.#flagForReview(
      credited,
      "the balance read before the revoke was credited, but what changed on the old address between that read and the revoke was not replayed"
    );

    return "needs_review";
  }

  /** A grant drawn down to nothing stays on chain and can still change, so only a move that sent no revoke at all has no window to replay. */
  #hadNothingToRevoke(move: UserWalletSeedMoveOutput): boolean {
    return move.readLimit === 0 && !move.revokeSentAt && !move.revokeTxHash;
  }

  /** Sets the allowance rather than adding to it, so sending it again on a retry changes nothing; one that expired since it was read is left out, as the chain refuses an expiry in the past. */
  async #grantFeeAllowance(move: UserWalletSeedMoveOutput, wallet: MovedWallet): Promise<void> {
    const hasExpired = !!move.feeExpiresAt && move.feeExpiresAt <= new Date();

    if (move.feeLimit === 0 || hasExpired) return;

    await this.managedUserWalletService.authorizeSpending(this.managedSignerService, {
      address: wallet.address,
      derivationIndex: wallet.id,
      limits: { fees: move.feeLimit },
      expiration: move.feeExpiresAt ?? undefined
    });
  }

  /** Marked as crediting before the grant is sent, so a run that dies in between is never mistaken for one that sent nothing. */
  async #creditBalance(move: UserWalletSeedMoveOutput, wallet: MovedWallet): Promise<UserWalletSeedMoveOutput | undefined> {
    const crediting = await this.#advance(move, { status: "crediting" });

    try {
      await this.deploymentAllowanceService.adjust(wallet, crediting.readLimit, { redo: true });
      return crediting;
    } catch (error) {
      if (!isUnknownTxOutcome(error)) {
        await this.#advance(crediting, { status: "revoked" });
        throw error;
      }

      if (error.txHash) return crediting;

      await this.#flagForReview(crediting, "the signer could not tell whether the credit on the new address was sent");
      return undefined;
    }
  }

  /** Refuses a change to a move another run has moved on since this run last saw it, so a step is never undone or taken twice. */
  async #advance(move: UserWalletSeedMoveOutput, patch: UserWalletSeedMovePatch): Promise<UserWalletSeedMoveOutput> {
    const advanced = await this.userWalletSeedMoveRepository.updateFrom(move.id, move.status, patch);

    if (!advanced) throw createError(409, "Another run changed this move", { moveId: move.id, expectedStatus: move.status });

    return advanced;
  }

  async #complete(move: UserWalletSeedMoveOutput): Promise<UserWalletSeedMoveOutcome> {
    await this.#advance(move, { status: "completed" });
    this.#logger.info({
      event: "USER_WALLET_SEED_MOVE_COMPLETED",
      userWalletId: move.userWalletId,
      moveId: move.id,
      fromSeedVersion: move.fromSeedVersion,
      toSeedVersion: move.toSeedVersion,
      readLimit: move.readLimit
    });

    return "moved";
  }

  async #flagForReview(move: UserWalletSeedMoveOutput, failure: string): Promise<UserWalletSeedMoveOutput> {
    this.#logger.error({ event: "USER_WALLET_SEED_MOVE_NEEDS_REVIEW", userWalletId: move.userWalletId, moveId: move.id, readLimit: move.readLimit, failure });

    return await this.#advance(move, { status: "failed", failure });
  }
}

function feeLimitOf(feeAllowance: FeeAllowance | undefined): number {
  const limit = feeAllowance?.allowance.spend_limit.find(({ denom }) => denom === FEE_DENOM);

  return limit ? parseInt(limit.amount, 10) : 0;
}
