import { mock } from "@akashnetwork/dev-config/test/mock";
import type { EncodeObject } from "@cosmjs/proto-signing";
import type { IndexedTx } from "@cosmjs/stargate";
import { describe, expect, it, vi } from "bun:test";

import type { SignAndBroadcastOptions } from "@src/billing/lib/batch-signing-client/batch-signing-client.service";
import type { Wallet } from "@src/billing/lib/wallet/wallet";
import type { ExternalSignerHttpSdkService } from "@src/billing/services/external-signer-http-sdk/external-signer-http-sdk.service";
import type { CreateLogger } from "@src/core";
import { TxManagerService } from "./tx-manager.service";

import { createAkashAddress } from "@test/seeders";

describe(TxManagerService.name, () => {
  describe("signAndBroadcastWithFundingWallet", () => {
    it("delegates to external signer with the grantee it names", async () => {
      const messages: EncodeObject[] = [{ typeUrl: "/test.MsgTest", value: {} }];
      const options = { granteeDerivationIndex: 7 };
      const txResult = mock<IndexedTx>({ code: 0, hash: "tx-hash", rawLog: "success" });

      const { service, externalSignerHttpSdkService } = setup({
        externalFundingResult: txResult
      });

      const result = await service.signAndBroadcastWithFundingWallet(messages, options);

      expect(externalSignerHttpSdkService.signAndBroadcastWithFundingWallet).toHaveBeenCalledWith(messages, options);
      expect(result).toEqual(txResult);
    });
  });

  describe("getFundingWalletAddress", () => {
    it("returns funding wallet address", async () => {
      const address = createAkashAddress();
      const { service, fundingWallet } = setup({ fundingWalletAddress: address });

      const result = await service.getFundingWalletAddress();

      expect(fundingWallet.getFirstAddress).toHaveBeenCalled();
      expect(result).toBe(address);
    });
  });

  describe("signAndBroadcastWithDerivedWallet", () => {
    it("delegates to external signer", async () => {
      const derivationIndex = 1;
      const messages: EncodeObject[] = [{ typeUrl: "/test.MsgTest", value: {} }];
      const options: SignAndBroadcastOptions = { fee: { granter: createAkashAddress() } };
      const txResult = mock<IndexedTx>({ code: 0, hash: "tx-hash", rawLog: "success" });

      const { service, externalSignerHttpSdkService } = setup({
        externalDerivedResult: txResult
      });

      const result = await service.signAndBroadcastWithDerivedWallet(derivationIndex, messages, options);

      expect(externalSignerHttpSdkService.signAndBroadcastWithDerivedWallet).toHaveBeenCalledWith(derivationIndex, messages, options);
      expect(result).toEqual(txResult);
    });
  });

  describe("getDerivedWalletAddress", () => {
    it("returns derived wallet address for given index", async () => {
      const index = 5;
      const address = createAkashAddress();
      const { service, derivedWallet } = setup({ derivedWalletAddress: address });

      const result = await service.getDerivedWalletAddress(index);

      expect(derivedWallet.getFirstAddress).toHaveBeenCalled();
      expect(result).toBe(address);
    });
  });

  describe("getDerivedWallet", () => {
    it("returns wallet from factory with correct index", () => {
      const index = 3;
      const { service, walletFactory, derivedWallet } = setup();

      const result = service.getDerivedWallet(index);

      expect(walletFactory).toHaveBeenCalledWith(index);
      expect(result).toBe(derivedWallet);
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: TxManagerService.name });
  });

  function setup(input?: {
    fundingWalletAddress?: string;
    derivedWalletAddress?: string;
    externalFundingResult?: IndexedTx;
    externalDerivedResult?: IndexedTx;
  }) {
    const fundingWallet = mock<Wallet>({
      getFirstAddress: vi.fn().mockResolvedValue(input?.fundingWalletAddress ?? createAkashAddress())
    });

    const derivedWallet = mock<Wallet>({
      getFirstAddress: vi.fn().mockResolvedValue(input?.derivedWalletAddress ?? createAkashAddress())
    });

    const walletFactory = vi.fn().mockReturnValue(derivedWallet);

    const walletResources = {
      v1: {
        masterWallet: fundingWallet,
        derivedWalletFactory: walletFactory
      },
      v2: {
        masterWallet: fundingWallet,
        derivedWalletFactory: walletFactory
      }
    };

    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const externalSignerHttpSdkService = mock<ExternalSignerHttpSdkService>({
      signAndBroadcastWithFundingWallet: vi
        .fn()
        .mockResolvedValue(input?.externalFundingResult ?? mock<IndexedTx>({ code: 0, hash: "default-hash", rawLog: "success" })),
      signAndBroadcastWithDerivedWallet: vi
        .fn()
        .mockResolvedValue(input?.externalDerivedResult ?? mock<IndexedTx>({ code: 0, hash: "default-hash", rawLog: "success" }))
    });

    const service = new TxManagerService(walletResources, createLogger, externalSignerHttpSdkService);

    return {
      service,
      fundingWallet,
      derivedWallet,
      walletFactory,
      logger,
      createLogger,
      externalSignerHttpSdkService
    };
  }
});
