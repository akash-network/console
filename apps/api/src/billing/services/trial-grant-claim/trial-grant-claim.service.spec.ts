import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { TxNotIncludedError, TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { TRIAL_GRANT_CLAIM_LAPSED_ERROR_CODE, TRIAL_GRANT_IN_FLIGHT_ERROR_CODE, TrialGrantClaimService } from "./trial-grant-claim.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const NOW = new Date("2026-11-28T12:00:00.000Z");
const SIGNER_REQUEST_TIMEOUT_MS = 180_000;
const LANDING_WINDOW_MS = SIGNER_REQUEST_TIMEOUT_MS + 60_000;

describe(TrialGrantClaimService.name, () => {
  describe("claim", () => {
    it("stamps the wallet with the moment of the claim outside the active organization's scope", async () => {
      const { service, userWalletRepository } = setup();
      const wallet = createUserWallet({ trialGrantClaimedAt: null });

      const claim = await service.claim(wallet);

      expect(claim).toEqual({ walletId: wallet.id, claimedAt: NOW });
      expect(userWalletRepository.unscoped).toHaveBeenCalledWith("wallet-provisioning");
      expect(userWalletRepository.updateById).toHaveBeenCalledWith(wallet.id, { trialGrantClaimedAt: NOW });
    });
  });

  describe("assertNoGrantInFlight", () => {
    it("lets through a wallet nobody claimed", () => {
      const { service } = setup();

      expect(() => service.assertNoGrantInFlight(createUserWallet({ trialGrantClaimedAt: null }))).not.toThrow();
    });

    it("refuses with a retriable conflict up to the last moment a grant could still land", () => {
      const { service } = setup();
      const wallet = createUserWallet({ trialGrantClaimedAt: new Date(NOW.getTime() - LANDING_WINDOW_MS) });

      expect(() => service.assertNoGrantInFlight(wallet)).toThrow(
        expect.objectContaining({
          status: 409,
          errorCode: TRIAL_GRANT_IN_FLIGHT_ERROR_CODE,
          message: "This wallet's trial is still being set up, please retry shortly"
        })
      );
    });

    it("lets through a wallet whose claim is past the moment a grant could still land", () => {
      const { service } = setup();
      const wallet = createUserWallet({ trialGrantClaimedAt: new Date(NOW.getTime() - LANDING_WINDOW_MS - 1) });

      expect(() => service.assertNoGrantInFlight(wallet)).not.toThrow();
    });

    it("measures the landing window from the signer's request timeout", () => {
      const { service } = setup({ signerRequestTimeoutMs: 10_000 });
      const wallet = createUserWallet({ trialGrantClaimedAt: new Date(NOW.getTime() - 70_001) });

      expect(() => service.assertNoGrantInFlight(wallet)).not.toThrow();
    });
  });

  describe("assertHeld", () => {
    it("accepts the claim the wallet still carries while its grants could still land", () => {
      const { service } = setup();
      const claimedAt = new Date(NOW.getTime() - 5_000);

      expect(() => service.assertHeld(createUserWallet({ trialGrantClaimedAt: new Date(claimedAt) }), { walletId: 1, claimedAt })).not.toThrow();
    });

    it("refuses a claim another activation took over", () => {
      const { service } = setup();
      const claimedAt = new Date(NOW.getTime() - 5_000);
      const wallet = createUserWallet({ trialGrantClaimedAt: new Date(NOW.getTime() - 1_000) });

      expect(() => service.assertHeld(wallet, { walletId: wallet.id, claimedAt })).toThrow(
        expect.objectContaining({
          status: 409,
          errorCode: TRIAL_GRANT_CLAIM_LAPSED_ERROR_CODE,
          message: "The trial grant took too long to save, so it is set up again"
        })
      );
    });

    it("refuses a claim the wallet no longer carries", () => {
      const { service } = setup();
      const wallet = createUserWallet({ trialGrantClaimedAt: null });

      expect(() => service.assertHeld(wallet, { walletId: wallet.id, claimedAt: new Date(NOW.getTime() - 5_000) })).toThrow(
        expect.objectContaining({ status: 409, errorCode: TRIAL_GRANT_CLAIM_LAPSED_ERROR_CODE })
      );
    });

    it("refuses its own claim once it has lapsed", () => {
      const { service } = setup();
      const claimedAt = new Date(NOW.getTime() - LANDING_WINDOW_MS - 1);
      const wallet = createUserWallet({ trialGrantClaimedAt: new Date(claimedAt) });

      expect(() => service.assertHeld(wallet, { walletId: wallet.id, claimedAt })).toThrow(
        expect.objectContaining({ status: 409, errorCode: TRIAL_GRANT_CLAIM_LAPSED_ERROR_CODE })
      );
    });
  });

  describe("releaseAfterFailedGrant", () => {
    it("frees the wallet after a failure that proves nothing is still on its way", async () => {
      const { service, userWalletRepository, logger } = setup();
      const claim = { walletId: 7, claimedAt: new Date(NOW.getTime() - 5_000) };

      await service.releaseAfterFailedGrant(claim, new TxNotIncludedError("EXPIRED_HASH"));

      expect(userWalletRepository.unscoped).toHaveBeenCalledWith("wallet-provisioning");
      expect(userWalletRepository.releaseTrialGrantClaim).toHaveBeenCalledWith(7, claim.claimedAt);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("keeps the claim and reports the grant when the signer could not decide whether it landed", async () => {
      const { service, userWalletRepository, logger } = setup();
      const claim = { walletId: 7, claimedAt: new Date(NOW.getTime() - 5_000) };

      await service.releaseAfterFailedGrant(claim, new TxOutcomeUnknownError("PENDING_HASH"));

      expect(userWalletRepository.releaseTrialGrantClaim).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith({ event: "TRIAL_GRANT_UNDECIDED", walletId: 7, claimedAt: claim.claimedAt, txHash: "PENDING_HASH" });
    });
  });

  describe("release", () => {
    it("clears the claim it was given", async () => {
      const { service, userWalletRepository } = setup();
      const claim = { walletId: 7, claimedAt: new Date(NOW.getTime() - 5_000) };

      await service.release(claim);

      expect(userWalletRepository.unscoped).toHaveBeenCalledWith("wallet-provisioning");
      expect(userWalletRepository.releaseTrialGrantClaim).toHaveBeenCalledWith(7, claim.claimedAt);
    });

    it("reports a claim it could not clear instead of failing, since the claim lapses by itself", async () => {
      const { service, userWalletRepository, logger } = setup();
      const claim = { walletId: 7, claimedAt: new Date(NOW.getTime() - 5_000) };
      const error = new Error("connection terminated");
      userWalletRepository.releaseTrialGrantClaim.mockRejectedValue(error);

      await expect(service.release(claim)).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith({ event: "TRIAL_GRANT_CLAIM_RELEASE_FAILED", walletId: 7, claimedAt: claim.claimedAt, error });
    });
  });

  function setup(input: { signerRequestTimeoutMs?: number } = {}) {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });

    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.unscoped.mockReturnValue(userWalletRepository);
    const billingConfigService = mockConfigService<BillingConfigService>({
      TX_SIGNER_REQUEST_TIMEOUT_MS: input.signerRequestTimeoutMs ?? SIGNER_REQUEST_TIMEOUT_MS
    });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const service = new TrialGrantClaimService(userWalletRepository, billingConfigService, createLogger);

    return { service, userWalletRepository, logger, createLogger };
  }
});
