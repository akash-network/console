import type { AuthzHttpService, ExactDepositDeploymentGrant } from "@akashnetwork/http-sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { faker } from "@faker-js/faker";
import addDays from "date-fns/addDays";
import subDays from "date-fns/subDays";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BillingConfig } from "@src/billing/providers";
import { TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import type { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { ManagedSignerService } from "../managed-signer/managed-signer.service";
import type { RpcMessageService } from "../rpc-message-service/rpc-message.service";
import { ManagedUserWalletService } from "./managed-user-wallet.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

type FundingTx = Awaited<ReturnType<ManagedSignerService["executeFundingTx"]>>;

describe(ManagedUserWalletService.name, () => {
  describe("createAndAuthorizeTrialSpending", () => {
    it("grants both trial allowances to the wallet at the given derivation index", async () => {
      const { service, signer, txManagerService, rpcMessageService } = setup();
      const addressIndex = faker.number.int({ min: 1 });
      const address = createAkashAddress();
      const feeGrantMsg = { typeUrl: "/fee-grant", value: {} } as unknown as EncodeObject;
      const depositGrantMsg = { typeUrl: "/deposit-grant", value: {} } as unknown as EncodeObject;
      txManagerService.getDerivedWalletAddress.mockResolvedValue(address);
      rpcMessageService.getFeesAllowanceGrantMsg.mockReturnValue(feeGrantMsg);
      rpcMessageService.getDepositDeploymentGrantMsg.mockReturnValue(depositGrantMsg);

      const result = await service.createAndAuthorizeTrialSpending(signer, { addressIndex });

      expect(txManagerService.getDerivedWalletAddress).toHaveBeenCalledWith(addressIndex);
      expect(result.address).toBe(address);
      expect(signer.executeFundingTx).toHaveBeenCalledWith([feeGrantMsg], { granteeDerivationIndex: addressIndex });
      expect(signer.executeFundingTx).toHaveBeenCalledWith([depositGrantMsg], { granteeDerivationIndex: addressIndex });
    });
  });

  describe("refillWalletFees", () => {
    it("throws 402 when wallet address is missing", async () => {
      const { service, signer } = setup();

      await expect(
        service.refillWalletFees(signer, {
          id: faker.number.int({ min: 1 }),
          address: null,
          isTrialing: false,
          createdAt: faker.date.past(),
          activatedAt: null
        })
      ).rejects.toMatchObject({
        status: 402
      });
    });

    it("grants the fee allowance to the wallet's derivation index", async () => {
      const { service, signer, rpcMessageService } = setup();
      const wallet = { id: faker.number.int({ min: 1 }), address: createAkashAddress(), isTrialing: false, createdAt: faker.date.past(), activatedAt: null };
      const grantMsg = { typeUrl: "/fee-grant", value: {} } as unknown as EncodeObject;
      rpcMessageService.getFeesAllowanceGrantMsg.mockReturnValue(grantMsg);

      await service.refillWalletFees(signer, wallet);

      expect(signer.executeFundingTx).toHaveBeenCalledWith([grantMsg], { granteeDerivationIndex: wallet.id });
    });

    it("authorizes fee spending without expiration for non-trialing wallet", async () => {
      const { service, signer, config, rpcMessageService } = setup();
      const wallet = { id: faker.number.int({ min: 1 }), address: createAkashAddress(), isTrialing: false, createdAt: faker.date.past(), activatedAt: null };

      await service.refillWalletFees(signer, wallet);

      expect(rpcMessageService.getFeesAllowanceGrantMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          grantee: wallet.address,
          limit: config.FEE_ALLOWANCE_REFILL_AMOUNT,
          expiration: undefined
        })
      );
    });

    it("authorizes fee spending with expiration for trialing wallet in trial window", async () => {
      const { service, signer, config, rpcMessageService } = setup();
      const createdAt = subDays(new Date(), 1);
      const wallet = { id: faker.number.int({ min: 1 }), address: createAkashAddress(), isTrialing: true, createdAt, activatedAt: null };

      await service.refillWalletFees(signer, wallet);

      const expectedExpiration = addDays(createdAt, config.TRIAL_ALLOWANCE_EXPIRATION_DAYS);
      expect(rpcMessageService.getFeesAllowanceGrantMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          expiration: expectedExpiration
        })
      );
    });

    it("authorizes fee spending without expiration for trialing wallet outside trial window", async () => {
      const { service, signer, config, rpcMessageService } = setup();
      const createdAt = subDays(new Date(), config.TRIAL_ALLOWANCE_EXPIRATION_DAYS + 1);
      const wallet = { id: faker.number.int({ min: 1 }), address: createAkashAddress(), isTrialing: true, createdAt, activatedAt: null };

      await service.refillWalletFees(signer, wallet);

      expect(rpcMessageService.getFeesAllowanceGrantMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          expiration: undefined
        })
      );
    });

    it("anchors the trial window to activation time when the wallet was created long before the trial started", async () => {
      const { service, signer, config, rpcMessageService } = setup();
      const createdAt = subDays(new Date(), config.TRIAL_ALLOWANCE_EXPIRATION_DAYS + 30);
      const activatedAt = subDays(new Date(), 1);
      const wallet = { id: faker.number.int({ min: 1 }), address: createAkashAddress(), isTrialing: true, createdAt, activatedAt };

      await service.refillWalletFees(signer, wallet);

      expect(rpcMessageService.getFeesAllowanceGrantMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          expiration: addDays(activatedAt, config.TRIAL_ALLOWANCE_EXPIRATION_DAYS)
        })
      );
    });
  });

  describe("createAndAuthorizeTrialSpending", () => {
    it("authorizes the configured trial deployment limit when no explicit limit is given", async () => {
      const { service, signer, config, rpcMessageService } = setup();

      const result = await service.createAndAuthorizeTrialSpending(signer, { addressIndex: 1 });

      expect(rpcMessageService.getDepositDeploymentGrantMsg).toHaveBeenCalledWith(expect.objectContaining({ limit: config.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT }));
      expect(result.limits.deployment).toBe(config.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT);
    });

    it("authorizes the explicit deployment limit instead of the configured trial amount", async () => {
      const { service, signer, config, rpcMessageService } = setup();

      const result = await service.createAndAuthorizeTrialSpending(signer, { addressIndex: 1, deploymentLimit: 5_000_000 });

      expect(rpcMessageService.getDepositDeploymentGrantMsg).toHaveBeenCalledWith(expect.objectContaining({ limit: 5_000_000 }));
      expect(result.limits.deployment).toBe(5_000_000);
      expect(result.limits.deployment).not.toBe(config.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT);
    });
  });

  describe("fee grant silent-drop recovery", () => {
    it("verifies the grant landed after a batched revoke+grant tx", async () => {
      const { service, signer, rpcMessageService, authzHttpService, logger } = setup();
      const wallet = { id: faker.number.int({ min: 1 }), address: createAkashAddress(), isTrialing: false, createdAt: faker.date.past(), activatedAt: null };

      authzHttpService.hasFeeAllowance.mockResolvedValueOnce(true).mockResolvedValueOnce(true);

      await service.refillWalletFees(signer, wallet);

      expect(authzHttpService.hasFeeAllowance).toHaveBeenCalledTimes(2);
      expect(rpcMessageService.getRevokeAllowanceMsg).toHaveBeenCalledTimes(1);
      expect(signer.executeFundingTx).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: "FEE_GRANT_SILENTLY_DROPPED" }));
      expect(logger.error).not.toHaveBeenCalledWith(expect.objectContaining({ event: "FEE_GRANT_REISSUE_FAILED" }));
    });

    it("re-issues the grant when the post-tx check reports it missing", async () => {
      const { service, signer, rpcMessageService, authzHttpService, logger } = setup();
      const wallet = { id: faker.number.int({ min: 1 }), address: createAkashAddress(), isTrialing: false, createdAt: faker.date.past(), activatedAt: null };
      const grantMsg = { typeUrl: "/fee-grant", value: {} } as unknown as EncodeObject;

      rpcMessageService.getFeesAllowanceGrantMsg.mockReturnValue(grantMsg);
      authzHttpService.hasFeeAllowance
        .mockResolvedValueOnce(true) // pre-tx: prior allowance exists, revoke is batched
        .mockResolvedValueOnce(false) // post-tx: grant silently dropped
        .mockResolvedValueOnce(true); // post-retry: grant re-issued successfully

      await service.refillWalletFees(signer, wallet);

      expect(authzHttpService.hasFeeAllowance).toHaveBeenCalledTimes(3);
      expect(signer.executeFundingTx).toHaveBeenCalledTimes(2);
      expect(signer.executeFundingTx).toHaveBeenNthCalledWith(2, [grantMsg], { granteeDerivationIndex: wallet.id });
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "FEE_GRANT_SILENTLY_DROPPED" }));
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.error).not.toHaveBeenCalledWith(expect.objectContaining({ event: "FEE_GRANT_REISSUE_FAILED" }));
    });

    it("throws BadGateway after the retry policy is exhausted", async () => {
      const { service, signer, authzHttpService, logger } = setup();
      const wallet = { id: faker.number.int({ min: 1 }), address: createAkashAddress(), isTrialing: false, createdAt: faker.date.past(), activatedAt: null };

      authzHttpService.hasFeeAllowance.mockResolvedValueOnce(true).mockResolvedValue(false);

      await expect(service.refillWalletFees(signer, wallet)).rejects.toMatchObject({ status: 502 });

      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "FEE_GRANT_SILENTLY_DROPPED" }));
      expect(logger.warn).toHaveBeenCalledTimes(3);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "FEE_GRANT_REISSUE_FAILED" }));
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it("skips post-tx verification when no prior allowance existed", async () => {
      const { service, signer, rpcMessageService, authzHttpService, logger } = setup();
      const wallet = { id: faker.number.int({ min: 1 }), address: createAkashAddress(), isTrialing: false, createdAt: faker.date.past(), activatedAt: null };

      authzHttpService.hasFeeAllowance.mockResolvedValue(false);

      await service.refillWalletFees(signer, wallet);

      expect(authzHttpService.hasFeeAllowance).toHaveBeenCalledTimes(1);
      expect(rpcMessageService.getRevokeAllowanceMsg).not.toHaveBeenCalled();
      expect(signer.executeFundingTx).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe("deployment spending authorization", () => {
    it("grants the deposit authorization at the requested limit to the wallet at the given derivation index", async () => {
      const { service, signer, config, rpcMessageService, authzHttpService } = setup();
      const address = createAkashAddress();
      const derivationIndex = faker.number.int({ min: 1 });
      const grantMsg = { typeUrl: "/deposit-grant", value: {} } as unknown as EncodeObject;
      rpcMessageService.getDepositDeploymentGrantMsg.mockReturnValue(grantMsg);

      await service.authorizeSpending(signer, { address, derivationIndex, limits: { deployment: 110_000_000, fees: config.FEE_ALLOWANCE_REFILL_AMOUNT } });

      expect(rpcMessageService.getDepositDeploymentGrantMsg).toHaveBeenCalledWith(
        expect.objectContaining({ grantee: address, denom: config.DEPLOYMENT_GRANT_DENOM, limit: 110_000_000 })
      );
      expect(signer.executeFundingTx).toHaveBeenCalledWith([grantMsg], { granteeDerivationIndex: derivationIndex });
      expect(authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee).not.toHaveBeenCalled();
    });

    it("revokes the deposit authorization instead of granting a zero limit", async () => {
      const { service, signer, config, rpcMessageService, authzHttpService, txManagerService } = setup();
      const address = createAkashAddress();
      const granter = await txManagerService.getFundingWalletAddress();
      const revokeMsg = { typeUrl: "/deposit-revoke", value: {} } as unknown as EncodeObject;
      rpcMessageService.getRevokeDepositDeploymentGrantMsg.mockReturnValue(revokeMsg);
      authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee.mockResolvedValue(mock<ExactDepositDeploymentGrant>());

      await service.authorizeSpending(signer, {
        address,
        derivationIndex: faker.number.int({ min: 1 }),
        limits: { deployment: 0, fees: config.FEE_ALLOWANCE_REFILL_AMOUNT }
      });

      expect(rpcMessageService.getDepositDeploymentGrantMsg).not.toHaveBeenCalled();
      expect(rpcMessageService.getRevokeDepositDeploymentGrantMsg).toHaveBeenCalledWith(expect.objectContaining({ granter, grantee: address }));
      expect(signer.executeFundingTx).toHaveBeenCalledWith([revokeMsg]);
    });

    it("broadcasts nothing for a zero limit when the wallet holds no deposit authorization", async () => {
      const { service, signer, config, rpcMessageService, authzHttpService, logger } = setup();
      authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee.mockResolvedValue(undefined);

      await service.authorizeSpending(signer, {
        address: createAkashAddress(),
        derivationIndex: faker.number.int({ min: 1 }),
        limits: { deployment: 0, fees: config.FEE_ALLOWANCE_REFILL_AMOUNT }
      });

      expect(rpcMessageService.getRevokeDepositDeploymentGrantMsg).not.toHaveBeenCalled();
      expect(signer.executeFundingTx).toHaveBeenCalledTimes(1);
      expect(signer.executeFundingTx).not.toHaveBeenCalledWith([expect.objectContaining({ typeUrl: "/deposit-revoke" })]);
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPOSIT_GRANT_ALREADY_ABSENT" }));
    });

    it("grants only the deposit authorization and returns its funding tx when asked for the deployment allowance alone", async () => {
      const { service, signer, config, rpcMessageService, txManagerService } = setup();
      const address = createAkashAddress();
      const derivationIndex = faker.number.int({ min: 1 });
      const granter = await txManagerService.getFundingWalletAddress();
      const grantMsg = { typeUrl: "/deposit-grant", value: {} } as unknown as EncodeObject;
      const tx = { code: 0, hash: "GRANT_HASH", rawLog: "" };
      rpcMessageService.getDepositDeploymentGrantMsg.mockReturnValue(grantMsg);
      signer.executeFundingTx.mockResolvedValue(tx as never);

      const result = await service.authorizeDeploymentSpendingOnly(signer, { address, derivationIndex, limit: 110_000_000 });

      expect(rpcMessageService.getDepositDeploymentGrantMsg).toHaveBeenCalledWith({
        granter,
        grantee: address,
        denom: config.DEPLOYMENT_GRANT_DENOM,
        limit: 110_000_000
      });
      expect(signer.executeFundingTx).toHaveBeenCalledTimes(1);
      expect(signer.executeFundingTx).toHaveBeenCalledWith([grantMsg], { granteeDerivationIndex: derivationIndex });
      expect(rpcMessageService.getFeesAllowanceGrantMsg).not.toHaveBeenCalled();
      expect(result).toBe(tx);
    });

    it("keeps refilling the fee allowance when the deployment limit drops to zero", async () => {
      const { service, signer, config, rpcMessageService, authzHttpService } = setup();
      authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee.mockResolvedValue(mock<ExactDepositDeploymentGrant>());

      await service.authorizeSpending(signer, {
        address: createAkashAddress(),
        derivationIndex: faker.number.int({ min: 1 }),
        limits: { deployment: 0, fees: config.FEE_ALLOWANCE_REFILL_AMOUNT }
      });

      expect(rpcMessageService.getFeesAllowanceGrantMsg).toHaveBeenCalledWith(expect.objectContaining({ limit: config.FEE_ALLOWANCE_REFILL_AMOUNT }));
    });
  });

  describe("when a grant fails", () => {
    it("waits for the fee grant to settle before reporting a refused deployment grant", async () => {
      const { service, signer, logger } = setup();
      const refusal = new Error("deployment grant refused");
      const feeGrant = Promise.withResolvers<FundingTx>();
      const reported = vi.fn();
      signer.executeFundingTx.mockImplementation(async messages => {
        if (messages[0].typeUrl === "/deposit-grant") throw refusal;
        return await feeGrant.promise;
      });

      const authorization = service.authorizeSpending(signer, {
        address: createAkashAddress(),
        derivationIndex: 3,
        limits: { deployment: 5_000_000, fees: 1_000 }
      });
      authorization.catch(reported);
      await vi.waitFor(() => expect(signer.executeFundingTx).toHaveBeenCalledTimes(2));
      await new Promise(resolve => setImmediate(resolve));

      expect(reported).not.toHaveBeenCalled();

      feeGrant.resolve(mock<FundingTx>());

      await expect(authorization).rejects.toBe(refusal);
      expect(logger.debug).not.toHaveBeenCalledWith(expect.objectContaining({ event: "SPENDING_AUTHORIZED" }));
    });

    it("reports the grant the signer could not decide over the one it refused", async () => {
      const { service, signer } = setup();
      const undecided = new TxOutcomeUnknownError("PENDING_FEE_GRANT");
      signer.executeFundingTx.mockImplementation(async messages => {
        throw messages[0].typeUrl === "/deposit-grant" ? new Error("deployment grant refused") : undecided;
      });

      await expect(
        service.authorizeSpending(signer, { address: createAkashAddress(), derivationIndex: 3, limits: { deployment: 5_000_000, fees: 1_000 } })
      ).rejects.toBe(undecided);
    });

    it("reports the first refusal when the signer decided both grants", async () => {
      const { service, signer } = setup();
      const deploymentRefusal = new Error("deployment grant refused");
      signer.executeFundingTx.mockImplementation(async messages => {
        throw messages[0].typeUrl === "/deposit-grant" ? deploymentRefusal : new Error("fee grant refused");
      });

      await expect(
        service.authorizeSpending(signer, { address: createAkashAddress(), derivationIndex: 3, limits: { deployment: 5_000_000, fees: 1_000 } })
      ).rejects.toBe(deploymentRefusal);
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: ManagedUserWalletService.name });
  });

  function setup() {
    const config: BillingConfig = {
      TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT: 500000,
      TRIAL_FEES_ALLOWANCE_AMOUNT: 100000,
      TRIAL_ALLOWANCE_EXPIRATION_DAYS: 14,
      FEE_ALLOWANCE_REFILL_AMOUNT: 200000,
      DEPLOYMENT_GRANT_DENOM: "uakt"
    } as BillingConfig;

    const txManagerService = mock<TxManagerService>();
    const rpcMessageService = mock<RpcMessageService>();
    const authzHttpService = mock<AuthzHttpService>();
    const signer = mock<ManagedSignerService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    txManagerService.getFundingWalletAddress.mockResolvedValue(createAkashAddress());
    authzHttpService.hasFeeAllowance.mockResolvedValue(false);
    rpcMessageService.getFeesAllowanceGrantMsg.mockReturnValue({ typeUrl: "/fee-grant", value: {} } as unknown as EncodeObject);
    rpcMessageService.getRevokeAllowanceMsg.mockReturnValue({ typeUrl: "/fee-revoke", value: {} } as unknown as EncodeObject);
    rpcMessageService.getDepositDeploymentGrantMsg.mockReturnValue({ typeUrl: "/deposit-grant", value: {} } as unknown as EncodeObject);
    rpcMessageService.getRevokeDepositDeploymentGrantMsg.mockReturnValue({ typeUrl: "/deposit-revoke", value: {} } as unknown as EncodeObject);
    signer.executeFundingTx.mockResolvedValue({ code: 0, hash: "hash", rawLog: "[]" } as never);

    const service = new ManagedUserWalletService(config, txManagerService, rpcMessageService, authzHttpService, createLogger);

    return { service, signer, config, txManagerService, rpcMessageService, authzHttpService, logger, createLogger };
  }
});
