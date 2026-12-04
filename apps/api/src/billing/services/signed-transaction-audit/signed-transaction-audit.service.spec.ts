import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { SignedTransactionAuditCursorRepository } from "@src/billing/repositories/signed-transaction-audit-cursor/signed-transaction-audit-cursor.repository";
import type { UserWalletOutput, UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import type { ExternalSignerHttpSdkService } from "@src/billing/services/external-signer-http-sdk/external-signer-http-sdk.service";
import type { CreateLogger } from "@src/core";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type { SignedChainTransaction, TransactionSignerRepository } from "@src/transaction/repositories/transaction-signer/transaction-signer.repository";
import { MAX_BLOCKS_BEHIND, MAX_BLOCKS_PER_AUDIT, SignedTransactionAuditService } from "./signed-transaction-audit.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createAkashAddress } from "@test/seeders/akash-address.seeder";

const NETWORK = "sandbox";
const CURSOR = 1_000;
const LATEST = 1_100;

describe(SignedTransactionAuditService.name, () => {
  describe("audit", () => {
    it("reports a user wallet's transaction the signer has no record of signing, and moves on past it", async () => {
      const userWallet = createAkashAddress();
      const { service, logger, cursorRepository } = setup({
        userWallets: [userWallet],
        signed: [
          { hash: "aa11", height: 1_050, signer: userWallet },
          { hash: "BB22", height: 1_060, signer: userWallet }
        ],
        unrecorded: ["AA11"]
      });

      const audit = await service.audit();

      const notSigned = { hash: "AA11", height: 1_050, signer: userWallet, wallet: "user" };
      expect(audit).toEqual({
        network: NETWORK,
        outcome: "audited",
        afterHeight: CURSOR,
        upToHeight: LATEST,
        managedTransactions: 2,
        notSignedBySigner: [notSigned]
      });
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith({ event: "TRANSACTION_NOT_SIGNED_BY_SIGNER", network: NETWORK, ...notSigned });
      expect(cursorRepository.saveHeight).toHaveBeenCalledWith(NETWORK, LATEST);
    });

    it("reports a funding wallet's transaction the signer has no record of signing as a funding wallet's", async () => {
      const fundingWallet = createAkashAddress();
      const { service, userWalletRepository } = setup({
        fundingWallets: [fundingWallet],
        signed: [{ hash: "CC33", height: 1_010, signer: fundingWallet }],
        unrecorded: ["CC33"]
      });

      const audit = await service.audit();

      expect(audit.notSignedBySigner).toEqual([{ hash: "CC33", height: 1_010, signer: fundingWallet, wallet: "funding" }]);
      expect(userWalletRepository.findByAddresses).not.toHaveBeenCalled();
    });

    it("reports nothing when the signer has a record of every managed transaction", async () => {
      const userWallet = createAkashAddress();
      const { service, logger, externalSignerHttpSdkService } = setup({
        userWallets: [userWallet],
        signed: [{ hash: "AA11", height: 1_050, signer: userWallet }]
      });

      const audit = await service.audit();

      expect(audit).toMatchObject({ outcome: "audited", managedTransactions: 1, notSignedBySigner: [] });
      expect(externalSignerHttpSdkService.findUnrecordedTransactions).toHaveBeenCalledWith(["AA11"]);
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({
        event: "SIGNED_TRANSACTIONS_AUDITED",
        network: NETWORK,
        outcome: "audited",
        afterHeight: CURSOR,
        upToHeight: LATEST,
        managedTransactions: 1,
        notSignedBySigner: 0
      });
    });

    it("leaves transactions of wallets Console does not manage out of what it asks the signer", async () => {
      const userWallet = createAkashAddress();
      const { service, externalSignerHttpSdkService, userWalletRepository } = setup({
        userWallets: [userWallet],
        signed: [
          { hash: "AA11", height: 1_050, signer: userWallet },
          { hash: "DD44", height: 1_051, signer: createAkashAddress() }
        ],
        unrecorded: ["DD44"]
      });

      const audit = await service.audit();

      expect(audit).toMatchObject({ managedTransactions: 1, notSignedBySigner: [] });
      expect(externalSignerHttpSdkService.findUnrecordedTransactions).toHaveBeenCalledWith(["AA11"]);
      expect(userWalletRepository.findByAddresses).toHaveBeenCalledTimes(1);
    });

    it("counts a transaction once when the chain lists its signer twice", async () => {
      const userWallet = createAkashAddress();
      const { service, externalSignerHttpSdkService } = setup({
        userWallets: [userWallet],
        signed: [
          { hash: "AA11", height: 1_050, signer: userWallet },
          { hash: "AA11", height: 1_050, signer: userWallet }
        ],
        unrecorded: ["AA11"]
      });

      const audit = await service.audit();

      expect(audit.notSignedBySigner).toHaveLength(1);
      expect(externalSignerHttpSdkService.findUnrecordedTransactions).toHaveBeenCalledWith(["AA11"]);
    });

    it("asks nothing of the signer and still moves on when no transaction was signed in the range", async () => {
      const { service, externalSignerHttpSdkService, cursorRepository } = setup({ signed: [] });

      const audit = await service.audit();

      expect(audit).toMatchObject({ outcome: "audited", managedTransactions: 0, notSignedBySigner: [] });
      expect(externalSignerHttpSdkService.getFundingWalletAddresses).not.toHaveBeenCalled();
      expect(externalSignerHttpSdkService.findUnrecordedTransactions).not.toHaveBeenCalled();
      expect(cursorRepository.saveHeight).toHaveBeenCalledWith(NETWORK, LATEST);
    });

    it("reads the chain from the last height it compared up to the latest indexed one", async () => {
      const { service, transactionSignerRepository } = setup({});

      await service.audit();

      expect(transactionSignerRepository.findSignedBetween).toHaveBeenCalledWith({ afterHeight: CURSOR, upToHeight: LATEST });
    });

    it("reads no more than one run's worth of blocks when it has fallen behind, and resumes from there", async () => {
      const { service, transactionSignerRepository, cursorRepository } = setup({ latestHeight: CURSOR + MAX_BLOCKS_PER_AUDIT + 1 });

      const audit = await service.audit();

      expect(audit).toMatchObject({ outcome: "audited", upToHeight: CURSOR + MAX_BLOCKS_PER_AUDIT });
      expect(transactionSignerRepository.findSignedBetween).toHaveBeenCalledWith({ afterHeight: CURSOR, upToHeight: CURSOR + MAX_BLOCKS_PER_AUDIT });
      expect(cursorRepository.saveHeight).toHaveBeenCalledWith(NETWORK, CURSOR + MAX_BLOCKS_PER_AUDIT);
    });

    it("asks the signer in requests of five hundred hashes and looks user wallets up a thousand addresses at a time", async () => {
      const signers = Array.from({ length: 1_001 }, () => createAkashAddress());
      const { service, externalSignerHttpSdkService, userWalletRepository } = setup({
        userWallets: signers,
        signed: signers.map((signer, index) => ({ hash: `H${index}`, height: 1_050, signer })),
        unrecorded: ["H0", "H1000"]
      });

      const audit = await service.audit();

      expect(userWalletRepository.findByAddresses.mock.calls.map(([addresses]) => addresses.length)).toEqual([1_000, 1]);
      expect(externalSignerHttpSdkService.findUnrecordedTransactions.mock.calls.map(([hashes]) => hashes.length)).toEqual([500, 500, 1]);
      expect(audit.notSignedBySigner.map(transaction => transaction.hash)).toEqual(["H0", "H1000"]);
    });

    it("starts from the chain's current height on its first run, comparing nothing the signer could not have recorded", async () => {
      const { service, cursorRepository, transactionSignerRepository, logger } = setup({ cursor: null });

      const audit = await service.audit();

      expect(audit).toEqual({ network: NETWORK, outcome: "restarted", reason: "first_run", upToHeight: LATEST, managedTransactions: 0, notSignedBySigner: [] });
      expect(cursorRepository.saveHeight).toHaveBeenCalledWith(NETWORK, LATEST);
      expect(transactionSignerRepository.findSignedBetween).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "SIGNED_TRANSACTIONS_AUDITED", outcome: "restarted", reason: "first_run" }));
    });

    it("starts over from the chain's current height when the signer keeps no record, and reports no transaction as unsigned", async () => {
      const userWallet = createAkashAddress();
      const { service, cursorRepository, logger } = setup({
        userWallets: [userWallet],
        signed: [{ hash: "AA11", height: 1_050, signer: userWallet }],
        unrecorded: null,
        latestHeight: CURSOR + MAX_BLOCKS_PER_AUDIT + 500
      });

      const audit = await service.audit();

      expect(audit).toMatchObject({
        outcome: "restarted",
        reason: "signer_keeps_no_record",
        upToHeight: CURSOR + MAX_BLOCKS_PER_AUDIT + 500,
        notSignedBySigner: []
      });
      expect(cursorRepository.saveHeight).toHaveBeenCalledTimes(1);
      expect(cursorRepository.saveHeight).toHaveBeenCalledWith(NETWORK, CURSOR + MAX_BLOCKS_PER_AUDIT + 500);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("starts over from the chain's current height once it is further behind than the signer is trusted to remember", async () => {
      const { service, cursorRepository, transactionSignerRepository } = setup({ latestHeight: CURSOR + MAX_BLOCKS_BEHIND + 1 });

      const audit = await service.audit();

      expect(audit).toMatchObject({ outcome: "restarted", reason: "too_far_behind", upToHeight: CURSOR + MAX_BLOCKS_BEHIND + 1 });
      expect(cursorRepository.saveHeight).toHaveBeenCalledWith(NETWORK, CURSOR + MAX_BLOCKS_BEHIND + 1);
      expect(transactionSignerRepository.findSignedBetween).not.toHaveBeenCalled();
    });

    it("still compares when it is exactly as far behind as the signer is trusted to remember", async () => {
      const { service } = setup({ latestHeight: CURSOR + MAX_BLOCKS_BEHIND });

      await expect(service.audit()).resolves.toMatchObject({ outcome: "audited", afterHeight: CURSOR, upToHeight: CURSOR + MAX_BLOCKS_PER_AUDIT });
    });

    it.each([
      ["has reached", CURSOR],
      ["is behind", CURSOR - 5]
    ])("does nothing when the indexed chain %s the last height it compared", async (_case, latestHeight) => {
      const { service, cursorRepository, transactionSignerRepository } = setup({ latestHeight });

      const audit = await service.audit();

      expect(audit).toEqual({ network: NETWORK, outcome: "nothing_to_audit", reason: "up_to_date", managedTransactions: 0, notSignedBySigner: [] });
      expect(cursorRepository.saveHeight).not.toHaveBeenCalled();
      expect(transactionSignerRepository.findSignedBetween).not.toHaveBeenCalled();
    });

    it("does nothing while no block is indexed", async () => {
      const { service, cursorRepository } = setup({ latestHeight: null });

      const audit = await service.audit();

      expect(audit).toEqual({ network: NETWORK, outcome: "nothing_to_audit", reason: "nothing_indexed", managedTransactions: 0, notSignedBySigner: [] });
      expect(cursorRepository.findHeight).not.toHaveBeenCalled();
      expect(cursorRepository.saveHeight).not.toHaveBeenCalled();
    });

    it("stays where it was when the signer cannot answer, so the same blocks are compared on the next run", async () => {
      const userWallet = createAkashAddress();
      const { service, cursorRepository, externalSignerHttpSdkService } = setup({
        userWallets: [userWallet],
        signed: [{ hash: "AA11", height: 1_050, signer: userWallet }]
      });
      const outage = new Error("The signer did not answer /v1/tx/unrecorded: database unavailable");
      externalSignerHttpSdkService.findUnrecordedTransactions.mockRejectedValue(outage);

      await expect(service.audit()).rejects.toBe(outage);

      expect(cursorRepository.saveHeight).not.toHaveBeenCalled();
    });
  });

  function setup(input: {
    cursor?: number | null;
    latestHeight?: number | null;
    signed?: SignedChainTransaction[];
    fundingWallets?: string[];
    userWallets?: string[];
    unrecorded?: string[] | null;
  }) {
    const transactionSignerRepository = mock<TransactionSignerRepository>();
    transactionSignerRepository.findLatestIndexedHeight.mockResolvedValue(input.latestHeight === null ? undefined : input.latestHeight ?? LATEST);
    transactionSignerRepository.findSignedBetween.mockResolvedValue(input.signed ?? []);

    const cursorRepository = mock<SignedTransactionAuditCursorRepository>();
    cursorRepository.findHeight.mockResolvedValue(input.cursor === null ? undefined : input.cursor ?? CURSOR);

    const managedUserWallets = new Set(input.userWallets ?? []);
    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.findByAddresses.mockImplementation(async addresses =>
      addresses.filter(address => managedUserWallets.has(address)).map(address => mock<UserWalletOutput>({ address }))
    );

    const unrecorded = input.unrecorded === null ? undefined : new Set(input.unrecorded ?? []);
    const externalSignerHttpSdkService = mock<ExternalSignerHttpSdkService>();
    externalSignerHttpSdkService.getFundingWalletAddresses.mockResolvedValue(input.fundingWallets ?? [createAkashAddress()]);
    externalSignerHttpSdkService.findUnrecordedTransactions.mockImplementation(async hashes => unrecorded && hashes.filter(hash => unrecorded.has(hash)));

    const logger = mock<ReturnType<CreateLogger>>();
    const service = new SignedTransactionAuditService(
      transactionSignerRepository,
      cursorRepository,
      userWalletRepository,
      externalSignerHttpSdkService,
      mockConfigService<CoreConfigService>({ NETWORK }),
      () => logger
    );

    return { service, transactionSignerRepository, cursorRepository, userWalletRepository, externalSignerHttpSdkService, logger };
  }
});
