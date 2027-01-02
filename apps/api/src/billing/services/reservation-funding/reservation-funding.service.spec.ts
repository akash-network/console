import { faker } from "@faker-js/faker";
import { subMinutes } from "date-fns";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ReservationOutput, ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import type { ReservationFundingOutput, ReservationFundingRepository } from "@src/billing/repositories/reservation-funding/reservation-funding.repository";
import type { WalletInitialized } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import type { BalancesService } from "@src/billing/services/balances/balances.service";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import type { DeploymentAllowanceService } from "@src/billing/services/deployment-allowance/deployment-allowance.service";
import { TxNotIncludedError, TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import type { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import type { ManagedUserWalletService } from "@src/billing/services/managed-user-wallet/managed-user-wallet.service";
import type { WalletInitializerService } from "@src/billing/services/wallet-initializer/wallet-initializer.service";
import type { TxPresenceService } from "@src/chain/services/tx-presence/tx-presence.service";
import type { CreateLogger } from "@src/core";
import { ReservationFundingService } from "./reservation-funding.service";

import { mockAllowanceHoldService } from "@test/mocks/allowance-hold-service.mock";
import { mockConfigService } from "@test/mocks/config-service.mock";
import { createAkashAddress } from "@test/seeders/akash-address.seeder";

describe(ReservationFundingService.name, () => {
  describe("fund", () => {
    it("grants the reservation's wallet its current deployment limit plus the month, records it landed and logs who funded it", async () => {
      const { service, request, reservation, wallet, balancesService, managedUserWalletService, managedSignerService, repository, logger } = setup();
      balancesService.retrieveDeploymentLimitAtLatestHeight.mockResolvedValue({ limit: 500_000, height: 1234 });

      const funding = await service.fund(request);

      expect(repository.createPending).toHaveBeenCalledWith({
        reservationId: reservation.id,
        stripeInvoiceId: request.stripeInvoiceId,
        address: wallet.address,
        amountCents: request.amountCents,
        fundedBy: request.fundedBy
      });
      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).toHaveBeenCalledWith(managedSignerService, {
        address: wallet.address,
        derivationIndex: wallet.id,
        limit: 500_000 + request.amountCents * 10_000
      });
      expect(repository.markLanded).toHaveBeenCalledWith("FUNDING_ID", "GRANT_HASH");
      expect(funding).toMatchObject({ status: "landed", txHash: "GRANT_HASH" });
      expect(logger.info).toHaveBeenCalledWith({
        event: "RESERVATION_FUNDED",
        reservationId: reservation.id,
        organizationId: reservation.organizationId,
        walletId: wallet.id,
        stripeInvoiceId: request.stripeInvoiceId,
        amountCents: request.amountCents,
        fundedBy: request.fundedBy,
        txHash: "GRANT_HASH"
      });
    });

    it("gives the wallet a fee allowance so it can sign its own leases", async () => {
      const { service, request, wallet, managedUserWalletService, managedSignerService } = setup();

      await service.fund(request);

      expect(managedUserWalletService.authorizeFeeSpendingOnly).toHaveBeenCalledWith(managedSignerService, {
        address: wallet.address,
        derivationIndex: wallet.id,
        limit: 5_000
      });
    });

    it("keeps the month recorded and answers 502 when the chain refuses the fee allowance", async () => {
      const { service, request, managedUserWalletService, repository, logger, walletInitializerService } = setup();
      managedUserWalletService.authorizeFeeSpendingOnly.mockResolvedValue({ code: 13, hash: "FEE_REFUSED", rawLog: "" });

      await expect(service.fund(request)).rejects.toMatchObject({ status: 502, txHash: "FEE_REFUSED" });

      expect(repository.markLanded).toHaveBeenCalledWith("FUNDING_ID", "GRANT_HASH");
      expect(repository.deletePending).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "RESERVATION_FUNDED" }));
      expect(walletInitializerService.activateReservationWallet).not.toHaveBeenCalled();
    });

    it("activates the reservation's wallet once its grant and fee allowance are on the chain, so it may spend", async () => {
      const { service, request, wallet, walletInitializerService, managedUserWalletService } = setup();

      await service.fund(request);

      expect(walletInitializerService.activateReservationWallet).toHaveBeenCalledWith(wallet.id);
      expect(managedUserWalletService.authorizeFeeSpendingOnly.mock.invocationCallOrder[0]).toBeLessThan(
        walletInitializerService.activateReservationWallet.mock.invocationCallOrder[0]
      );
    });

    it("activates the wallet of a month funded before, so funding the invoice again lets it spend", async () => {
      const { service, request, wallet, repository, walletInitializerService } = setup();
      repository.findByInvoiceId.mockResolvedValue(fundingOf(request, { status: "landed", txHash: "EARLIER" }));

      await service.fund(request);

      expect(walletInitializerService.activateReservationWallet).toHaveBeenCalledWith(wallet.id);
    });

    it("finishes the fee allowance of a month already granted when the wallet has none", async () => {
      const { service, request, wallet, repository, managedUserWalletService, managedSignerService } = setup();
      const earlier = fundingOf(request, { status: "landed", txHash: "EARLIER" });
      repository.findByInvoiceId.mockResolvedValue(earlier);
      managedUserWalletService.hasFeeAllowanceFromFundingWallet.mockResolvedValue(false);

      await expect(service.fund(request)).resolves.toBe(earlier);

      expect(managedUserWalletService.hasFeeAllowanceFromFundingWallet).toHaveBeenCalledWith(wallet.address);
      expect(managedUserWalletService.authorizeFeeSpendingOnly).toHaveBeenCalledWith(managedSignerService, {
        address: wallet.address,
        derivationIndex: wallet.id,
        limit: 5_000
      });
      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).not.toHaveBeenCalled();
    });

    it("answers 502 when the fee allowance a month already granted was missing is refused again", async () => {
      const { service, request, repository, managedUserWalletService } = setup();
      repository.findByInvoiceId.mockResolvedValue(fundingOf(request, { status: "landed", txHash: "EARLIER" }));
      managedUserWalletService.hasFeeAllowanceFromFundingWallet.mockResolvedValue(false);
      managedUserWalletService.authorizeFeeSpendingOnly.mockResolvedValue({ code: 13, hash: "FEE_REFUSED", rawLog: "" });

      await expect(service.fund(request)).rejects.toMatchObject({ status: 502 });
    });

    it("finishes the fee allowance when a pending month is confirmed on chain", async () => {
      const { service, request, repository, txPresenceService, managedUserWalletService } = setup();
      repository.findByInvoiceId.mockResolvedValue(fundingOf(request, { status: "pending", txHash: "EARLIER" }));
      txPresenceService.findTx.mockResolvedValue({ code: 0, height: 10 } as never);
      managedUserWalletService.hasFeeAllowanceFromFundingWallet.mockResolvedValue(false);

      await service.fund(request);

      expect(managedUserWalletService.authorizeFeeSpendingOnly).toHaveBeenCalled();
    });

    it("matches a repeated request to its reservation however the id is cased", async () => {
      const { service, request, repository } = setup();
      const earlier = fundingOf(request, { status: "landed", txHash: "EARLIER" });
      repository.findByInvoiceId.mockResolvedValue(earlier);

      await expect(service.fund({ ...request, reservationId: request.reservationId.toUpperCase() })).resolves.toBe(earlier);
    });

    it("releases the invoice and answers 422 when the new limit cannot be represented exactly", async () => {
      const { service, request, balancesService, repository, managedUserWalletService } = setup();
      balancesService.retrieveDeploymentLimitAtLatestHeight.mockResolvedValue({ limit: Number.MAX_SAFE_INTEGER - request.amountCents * 10_000 + 1, height: 1 });

      await expect(service.fund(request)).rejects.toMatchObject({ status: 422 });

      expect(repository.deletePending).toHaveBeenCalledWith("FUNDING_ID");
      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).not.toHaveBeenCalled();
    });

    it("grants a new limit that is exactly the largest one the wallet can hold", async () => {
      const { service, request, balancesService, managedUserWalletService } = setup();
      balancesService.retrieveDeploymentLimitAtLatestHeight.mockResolvedValue({ limit: Number.MAX_SAFE_INTEGER - request.amountCents * 10_000, height: 1 });

      await service.fund(request);

      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ limit: Number.MAX_SAFE_INTEGER })
      );
    });

    it("grants the reservation's own wallet, created for it, never the team's", async () => {
      const { service, request, reservation, walletInitializerService } = setup();

      await service.fund(request);

      expect(walletInitializerService.ensureReservationWallet).toHaveBeenCalledWith(reservation);
    });

    it("watches the grant so the cached balance follows it", async () => {
      const { service, request, wallet, balancesService, deploymentAllowanceService } = setup();
      balancesService.retrieveDeploymentLimitAtLatestHeight.mockResolvedValue({ limit: 7, height: 99 });

      await service.fund(request);

      expect(deploymentAllowanceService.watch).toHaveBeenCalledWith(
        { id: wallet.id, address: wallet.address },
        { txHash: "GRANT_HASH", readHeight: 99, readLimit: 7, sentAt: expect.any(String) }
      );
    });

    it("records the funding pending before reading the limit it grants on", async () => {
      const { service, request, balancesService, repository } = setup();

      await service.fund(request);

      expect(repository.createPending.mock.invocationCallOrder[0]).toBeLessThan(
        balancesService.retrieveDeploymentLimitAtLatestHeight.mock.invocationCallOrder[0]
      );
    });

    it("answers 404 for a reservation that does not exist and grants nothing", async () => {
      const { service, request, reservationRepository, managedUserWalletService } = setup();
      reservationRepository.findById.mockResolvedValue(undefined);

      await expect(service.fund(request)).rejects.toMatchObject({ status: 404 });

      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).not.toHaveBeenCalled();
    });

    it("returns the landed funding of an invoice already funded, without granting again", async () => {
      const { service, request, repository, managedUserWalletService } = setup();
      const earlier = fundingOf(request, { status: "landed", txHash: "EARLIER" });
      repository.findByInvoiceId.mockResolvedValue(earlier);

      await expect(service.fund(request)).resolves.toBe(earlier);

      expect(repository.createPending).not.toHaveBeenCalled();
      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).not.toHaveBeenCalled();
      expect(managedUserWalletService.authorizeFeeSpendingOnly).not.toHaveBeenCalled();
    });

    it("refuses an invoice that already funded another reservation", async () => {
      const { service, request, repository, managedUserWalletService } = setup();
      repository.findByInvoiceId.mockResolvedValue(fundingOf({ ...request, reservationId: faker.string.uuid() }, { status: "landed" }));

      await expect(service.fund(request)).rejects.toMatchObject({ status: 409 });

      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).not.toHaveBeenCalled();
    });

    it("refuses when another request is funding the same invoice", async () => {
      const { service, request, repository, managedUserWalletService } = setup();
      repository.createPending.mockResolvedValue(undefined);

      await expect(service.fund(request)).rejects.toMatchObject({ status: 409 });

      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).not.toHaveBeenCalled();
    });

    it("marks a pending funding landed when its grant is on chain, without granting again", async () => {
      const { service, request, repository, txPresenceService, managedUserWalletService } = setup();
      repository.findByInvoiceId.mockResolvedValue(fundingOf(request, { status: "pending", txHash: "EARLIER" }));
      txPresenceService.findTx.mockResolvedValue({ code: 0, height: 10 } as never);

      await service.fund(request);

      expect(repository.markLanded).toHaveBeenCalledWith("FUNDING_ID", "EARLIER");
      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).not.toHaveBeenCalled();
    });

    it("grants again when the pending funding's grant was refused on chain", async () => {
      const { service, request, repository, txPresenceService, managedUserWalletService } = setup();
      repository.findByInvoiceId.mockResolvedValue(fundingOf(request, { status: "pending", txHash: "EARLIER" }));
      txPresenceService.findTx.mockResolvedValue({ code: 5, height: 10 } as never);

      await service.fund(request);

      expect(repository.deletePending).toHaveBeenCalledWith("FUNDING_ID");
      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).toHaveBeenCalled();
    });

    it("grants again once a pending funding's grant can no longer land", async () => {
      const { service, request, repository, txPresenceService, managedUserWalletService } = setup();
      repository.findByInvoiceId.mockResolvedValue(fundingOf(request, { status: "pending", txHash: "EARLIER", createdAt: subMinutes(new Date(), 14) }));
      txPresenceService.findTx.mockResolvedValue(null);

      await service.fund(request);

      expect(repository.deletePending).toHaveBeenCalledWith("FUNDING_ID");
      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).toHaveBeenCalled();
    });

    it("refuses while a pending funding's grant may still land", async () => {
      const { service, request, repository, txPresenceService, managedUserWalletService, logger } = setup();
      repository.findByInvoiceId.mockResolvedValue(fundingOf(request, { status: "pending", txHash: "EARLIER", createdAt: subMinutes(new Date(), 12) }));
      txPresenceService.findTx.mockResolvedValue(null);

      await expect(service.fund(request)).rejects.toMatchObject({
        status: 503,
        message: "The month's grant may still be landing, so it is not granted again until its outcome is known"
      });

      expect(repository.deletePending).not.toHaveBeenCalled();
      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ event: "RESERVATION_FUNDING_UNDECIDED", fundingId: "FUNDING_ID", txHash: "EARLIER" })
      );
    });

    it("refuses a pending funding with no hash, since nothing can prove it did not land", async () => {
      const { service, request, repository, managedUserWalletService } = setup();
      repository.findByInvoiceId.mockResolvedValue(fundingOf(request, { status: "pending", txHash: null, createdAt: subMinutes(new Date(), 60) }));

      await expect(service.fund(request)).rejects.toMatchObject({ status: 503 });

      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).not.toHaveBeenCalled();
    });

    it("reads the allowance under the wallet's hold, past the last change that settled before it", async () => {
      const settledAt = faker.date.recent();
      const { service, request, wallet, balancesService, allowanceHoldService } = setup({ settledAt });

      await service.fund(request);

      expect(allowanceHoldService.whileGranting).toHaveBeenCalledWith(wallet.id, expect.any(Function));
      expect(balancesService.retrieveDeploymentLimitAtLatestHeight).toHaveBeenCalledWith(wallet, { settledAt });
    });

    it("releases the invoice when the deployment limit cannot be read", async () => {
      const { service, request, balancesService, repository, managedUserWalletService } = setup();
      const error = new Error("rest unavailable");
      balancesService.retrieveDeploymentLimitAtLatestHeight.mockRejectedValue(error);

      await expect(service.fund(request)).rejects.toBe(error);

      expect(repository.deletePending).toHaveBeenCalledWith("FUNDING_ID");
      expect(managedUserWalletService.authorizeDeploymentSpendingOnly).not.toHaveBeenCalled();
    });

    it("releases the invoice and answers 502 when the chain refuses the grant", async () => {
      const { service, request, managedUserWalletService, repository } = setup();
      managedUserWalletService.authorizeDeploymentSpendingOnly.mockResolvedValue({ code: 5, hash: "REFUSED", rawLog: "" });

      await expect(service.fund(request)).rejects.toMatchObject({ status: 502, txHash: "REFUSED" });

      expect(repository.deletePending).toHaveBeenCalledWith("FUNDING_ID");
      expect(repository.markLanded).not.toHaveBeenCalled();
      expect(repository.attachTxHash).not.toHaveBeenCalled();
    });

    it("records the month landed when the signer answers with no transaction, with no hash to keep", async () => {
      const { service, request, managedUserWalletService, repository } = setup();
      managedUserWalletService.authorizeDeploymentSpendingOnly.mockResolvedValue(undefined as never);

      await service.fund(request);

      expect(repository.attachTxHash).not.toHaveBeenCalled();
      expect(repository.markLanded).toHaveBeenCalledWith("FUNDING_ID", undefined);
    });

    it("releases the invoice when the grant provably never landed", async () => {
      const { service, request, managedUserWalletService, repository } = setup();
      const error = new TxNotIncludedError();
      managedUserWalletService.authorizeDeploymentSpendingOnly.mockRejectedValue(error);

      await expect(service.fund(request)).rejects.toBe(error);

      expect(repository.deletePending).toHaveBeenCalledWith("FUNDING_ID");
    });

    it("keeps the pending funding when storing the grant's hash fails, so a retry never grants the month twice", async () => {
      const { service, request, repository } = setup();
      const failure = new Error("connection lost");
      repository.attachTxHash.mockRejectedValue(failure);

      await expect(service.fund(request)).rejects.toBe(failure);

      expect(repository.deletePending).not.toHaveBeenCalled();
      expect(repository.markLanded).not.toHaveBeenCalled();
    });

    it("keeps the grant's hash on the pending funding as soon as the chain accepts it, so a failed write after can still be settled", async () => {
      const { service, request, repository } = setup();
      const failure = new Error("connection lost");
      repository.markLanded.mockRejectedValue(failure);

      await expect(service.fund(request)).rejects.toBe(failure);

      expect(repository.attachTxHash).toHaveBeenCalledWith("FUNDING_ID", "GRANT_HASH");
      expect(repository.deletePending).not.toHaveBeenCalled();
    });

    it("keeps the invoice pending with the grant's hash when the signer cannot tell whether it landed", async () => {
      const { service, request, managedUserWalletService, repository, deploymentAllowanceService } = setup();
      const error = new TxOutcomeUnknownError("MAYBE");
      managedUserWalletService.authorizeDeploymentSpendingOnly.mockRejectedValue(error);

      await expect(service.fund(request)).rejects.toBe(error);

      expect(repository.deletePending).not.toHaveBeenCalled();
      expect(repository.attachTxHash).toHaveBeenCalledWith("FUNDING_ID", "MAYBE");
      expect(deploymentAllowanceService.watch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ txHash: "MAYBE" }));
    });

    it("still reports the grant's outcome as unknown and watches it when its hash cannot be stored", async () => {
      const { service, request, wallet, repository, managedUserWalletService, deploymentAllowanceService, logger } = setup();
      const error = new TxOutcomeUnknownError("MAYBE");
      const failure = new Error("connection lost");
      managedUserWalletService.authorizeDeploymentSpendingOnly.mockRejectedValue(error);
      repository.attachTxHash.mockRejectedValue(failure);

      await expect(service.fund(request)).rejects.toBe(error);

      expect(deploymentAllowanceService.watch).toHaveBeenCalledWith({ id: wallet.id, address: wallet.address }, expect.objectContaining({ txHash: "MAYBE" }));
      expect(repository.deletePending).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith({ event: "RESERVATION_FUNDING_HASH_NOT_KEPT", fundingId: "FUNDING_ID", txHash: "MAYBE", error: failure });
    });

    it("keeps the invoice pending with no hash when the signer cannot tell and gave none", async () => {
      const { service, request, managedUserWalletService, repository } = setup();
      const error = new TxOutcomeUnknownError();
      managedUserWalletService.authorizeDeploymentSpendingOnly.mockRejectedValue(error);

      await expect(service.fund(request)).rejects.toBe(error);

      expect(repository.deletePending).not.toHaveBeenCalled();
      expect(repository.attachTxHash).not.toHaveBeenCalled();
    });
  });

  describe("list", () => {
    it("lists the reservation's fundings", async () => {
      const { service, request, repository } = setup();
      const fundings = [fundingOf(request, { status: "landed" })];
      repository.listByReservationId.mockResolvedValue(fundings);

      await expect(service.list(request.reservationId)).resolves.toBe(fundings);
      expect(repository.listByReservationId).toHaveBeenCalledWith(request.reservationId);
    });

    it("answers 404 for a reservation that does not exist", async () => {
      const { service, reservationRepository } = setup();
      reservationRepository.findById.mockResolvedValue(undefined);

      await expect(service.list(faker.string.uuid())).rejects.toMatchObject({ status: 404 });
    });
  });

  function fundingOf(
    request: { reservationId: string; stripeInvoiceId: string; amountCents: number; fundedBy: string },
    overrides: Partial<ReservationFundingOutput>
  ): ReservationFundingOutput {
    return {
      id: "FUNDING_ID",
      reservationId: request.reservationId,
      stripeInvoiceId: request.stripeInvoiceId,
      address: createAkashAddress(),
      amountCents: request.amountCents,
      status: "pending",
      txHash: null,
      fundedBy: request.fundedBy,
      createdAt: new Date(),
      ...overrides
    };
  }

  function setup(input: { settledAt?: Date } = {}) {
    const reservationRepository = mock<ReservationRepository>();
    const repository = mock<ReservationFundingRepository>();
    const walletInitializerService = mock<WalletInitializerService>();
    const balancesService = mock<BalancesService>();
    const managedUserWalletService = mock<ManagedUserWalletService>();
    const managedSignerService = mock<ManagedSignerService>();
    const txPresenceService = mock<TxPresenceService>();
    const deploymentAllowanceService = mock<DeploymentAllowanceService>();
    const allowanceHoldService = mockAllowanceHoldService({ settledAt: input.settledAt });
    const billingConfigService = mockConfigService<BillingConfigService>({ TX_SIGNER_REQUEST_TIMEOUT_MS: 180_000, FEE_ALLOWANCE_REFILL_AMOUNT: 5_000 });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const reservation = {
      id: faker.string.uuid(),
      organizationId: faker.string.uuid(),
      providerAddress: createAkashAddress(),
      monthlyFeeCents: 100_000
    } as ReservationOutput;
    const wallet = { id: faker.number.int({ min: 1, max: 100_000 }), address: createAkashAddress() } as WalletInitialized;
    const request = {
      reservationId: reservation.id,
      stripeInvoiceId: `in_${faker.string.alphanumeric(14)}`,
      amountCents: 103_000,
      fundedBy: faker.internet.email()
    };

    reservationRepository.findById.mockResolvedValue(reservation);
    repository.findByInvoiceId.mockResolvedValue(undefined);
    repository.createPending.mockImplementation(async input => fundingOf({ ...request, ...input }, { status: "pending" }));
    repository.markLanded.mockImplementation(async (_id, txHash) => fundingOf(request, { status: "landed", txHash: txHash ?? null }));
    walletInitializerService.ensureReservationWallet.mockResolvedValue(wallet);
    balancesService.retrieveDeploymentLimitAtLatestHeight.mockResolvedValue({ limit: 0, height: 1 });
    managedUserWalletService.authorizeDeploymentSpendingOnly.mockResolvedValue({ code: 0, hash: "GRANT_HASH", rawLog: "" });
    managedUserWalletService.authorizeFeeSpendingOnly.mockResolvedValue({ code: 0, hash: "FEE_HASH", rawLog: "" });
    managedUserWalletService.hasFeeAllowanceFromFundingWallet.mockResolvedValue(true);

    const service = new ReservationFundingService(
      reservationRepository,
      repository,
      walletInitializerService,
      balancesService,
      managedUserWalletService,
      managedSignerService,
      txPresenceService,
      deploymentAllowanceService,
      allowanceHoldService,
      billingConfigService,
      createLogger
    );

    return {
      service,
      allowanceHoldService,
      request,
      reservation,
      wallet,
      reservationRepository,
      repository,
      walletInitializerService,
      balancesService,
      managedUserWalletService,
      managedSignerService,
      txPresenceService,
      deploymentAllowanceService,
      logger
    };
  }
});
