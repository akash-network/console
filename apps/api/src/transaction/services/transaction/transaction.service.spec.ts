import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { GetAddressTransactionsResponse } from "@src/address/http-schemas/address.schema";
import MemoryCacheEngine from "@src/caching/memoryCacheEngine";
import type { ChainIndexerAddressTransactionsService } from "@src/chain-indexer/services/address-transactions/chain-indexer-address-transactions.service";
import type { ChainIndexerDelegationService, DelegatedEndpoint } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import type { ChainIndexerTransactionsService } from "@src/chain-indexer/services/transactions/chain-indexer-transactions.service";
import type { GetTransactionByHashResponse, ListTransactionsResponse } from "@src/transaction/http-schemas/transaction.schema";
import type { TransactionRepository } from "@src/transaction/repositories/transaction/transaction.repository";
import { TransactionService } from "./transaction.service";

describe(TransactionService.name, () => {
  describe("getTransactions", () => {
    it("reads the legacy database while transactions are not delegated", async () => {
      const { service, transactionRepository, chainIndexerTransactions } = setup();
      const legacy = mock<ListTransactionsResponse>();
      transactionRepository.getTransactions.mockResolvedValue(legacy);

      expect(await service.getTransactions(5)).toBe(legacy);
      expect(transactionRepository.getTransactions).toHaveBeenCalledWith(5);
      expect(chainIndexerTransactions.getTransactions).not.toHaveBeenCalled();
    });

    it("serves from chain-indexer once transactions are delegated", async () => {
      const { service, transactionRepository, chainIndexerTransactions } = setup({ delegated: ["transactions"] });
      const delegated = mock<ListTransactionsResponse>();
      chainIndexerTransactions.getTransactions.mockResolvedValue(delegated);

      expect(await service.getTransactions(5)).toBe(delegated);
      expect(chainIndexerTransactions.getTransactions).toHaveBeenCalledWith(5);
      expect(transactionRepository.getTransactions).not.toHaveBeenCalled();
    });

    it("falls back to the legacy database when chain-indexer fails", async () => {
      const { service, transactionRepository, chainIndexerTransactions } = setup({ delegated: ["transactions"] });
      const legacy = mock<ListTransactionsResponse>();
      transactionRepository.getTransactions.mockResolvedValue(legacy);
      chainIndexerTransactions.getTransactions.mockRejectedValue(new Error("chain-indexer is down"));

      expect(await service.getTransactions(5)).toBe(legacy);
    });

    it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
      const { service, transactionRepository, chainIndexerTransactions } = setup({ delegated: ["transactions"], chainIndexerOnly: ["transactions"] });
      chainIndexerTransactions.getTransactions.mockRejectedValue(new Error("chain-indexer is down"));

      await expect(service.getTransactions(5)).rejects.toThrow("chain-indexer is down");
      expect(transactionRepository.getTransactions).not.toHaveBeenCalled();
    });
  });

  describe("getTransactionByHash", () => {
    it("reads the legacy database while transactions are not delegated", async () => {
      const { service, transactionRepository, chainIndexerTransactions } = setup({ delegated: ["addressTransactions"] });
      const legacy = mock<GetTransactionByHashResponse>();
      transactionRepository.getTransactionByHash.mockResolvedValue(legacy);

      expect(await service.getTransactionByHash("AB12")).toBe(legacy);
      expect(transactionRepository.getTransactionByHash).toHaveBeenCalledWith("AB12");
      expect(chainIndexerTransactions.getTransactionByHash).not.toHaveBeenCalled();
    });

    it("serves from chain-indexer once transactions are delegated, including a hash it does not have", async () => {
      const { service, transactionRepository, chainIndexerTransactions } = setup({ delegated: ["transactions"] });
      const delegated = mock<GetTransactionByHashResponse>();
      chainIndexerTransactions.getTransactionByHash.mockImplementation(async hash => (hash === "AB12" ? delegated : null));

      expect(await service.getTransactionByHash("AB12")).toBe(delegated);
      expect(await service.getTransactionByHash("CD34")).toBeNull();
      expect(transactionRepository.getTransactionByHash).not.toHaveBeenCalled();
    });

    it("falls back to the legacy database when chain-indexer fails", async () => {
      const { service, transactionRepository, chainIndexerTransactions } = setup({ delegated: ["transactions"] });
      const legacy = mock<GetTransactionByHashResponse>();
      transactionRepository.getTransactionByHash.mockResolvedValue(legacy);
      chainIndexerTransactions.getTransactionByHash.mockRejectedValue(new Error("chain-indexer is down"));

      expect(await service.getTransactionByHash("AB12")).toBe(legacy);
    });

    it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
      const { service, transactionRepository, chainIndexerTransactions } = setup({ delegated: ["transactions"], chainIndexerOnly: ["transactions"] });
      chainIndexerTransactions.getTransactionByHash.mockRejectedValue(new Error("chain-indexer is down"));

      await expect(service.getTransactionByHash("AB12")).rejects.toThrow("chain-indexer is down");
      expect(transactionRepository.getTransactionByHash).not.toHaveBeenCalled();
    });
  });

  describe("getTransactionsByAddress", () => {
    it("reports a further page when the address has more transactions than the page holds", async () => {
      const { service, transactionRepository } = setup();
      const transactions = [createAddressTransaction(), createAddressTransaction(), createAddressTransaction()];
      transactionRepository.findTransactionsByAddress.mockResolvedValue(transactions);

      const page = await service.getTransactionsByAddress("akash1test123", 4, 2);

      expect(page).toEqual({ results: transactions.slice(0, 2), hasMore: true });
      expect(transactionRepository.findTransactionsByAddress).toHaveBeenCalledWith("akash1test123", 4, 3);
    });

    it("reports no further page when the page holds the last transactions of the address", async () => {
      const { service, transactionRepository } = setup();
      const transactions = [createAddressTransaction(), createAddressTransaction()];
      transactionRepository.findTransactionsByAddress.mockResolvedValue(transactions);

      const page = await service.getTransactionsByAddress("akash1test123", 0, 2);

      expect(page).toEqual({ results: transactions, hasMore: false });
    });
  });

  describe("getLatestTransactionsByAddress", () => {
    it("lists the newest transactions of the address from the legacy database while address history is not delegated", async () => {
      const { service, transactionRepository, chainIndexerAddressTransactions } = setup({ delegated: ["transactions"] });
      const transactions = [createAddressTransaction()];
      transactionRepository.findTransactionsByAddress.mockResolvedValue(transactions);

      const latestTransactions = await service.getLatestTransactionsByAddress("akash1test123", 5);

      expect(latestTransactions).toEqual(transactions);
      expect(transactionRepository.findTransactionsByAddress).toHaveBeenCalledWith("akash1test123", 0, 5);
      expect(chainIndexerAddressTransactions.getTransactionsByAddress).not.toHaveBeenCalled();
    });

    it("lists them from chain-indexer once address history is delegated", async () => {
      const { service, transactionRepository, chainIndexerAddressTransactions } = setup({ delegated: ["addressTransactions"] });
      const transactions = [createAddressTransaction()];
      chainIndexerAddressTransactions.getTransactionsByAddress.mockResolvedValue({ results: transactions, hasMore: true });

      const latestTransactions = await service.getLatestTransactionsByAddress("akash1test123", 5);

      expect(latestTransactions).toEqual(transactions);
      expect(chainIndexerAddressTransactions.getTransactionsByAddress).toHaveBeenCalledWith("akash1test123", 0, 5);
      expect(transactionRepository.findTransactionsByAddress).not.toHaveBeenCalled();
    });

    it("falls back to the legacy database when chain-indexer fails", async () => {
      const { service, transactionRepository, chainIndexerAddressTransactions } = setup({ delegated: ["addressTransactions"] });
      const transactions = [createAddressTransaction()];
      transactionRepository.findTransactionsByAddress.mockResolvedValue(transactions);
      chainIndexerAddressTransactions.getTransactionsByAddress.mockRejectedValue(new Error("chain-indexer is down"));

      expect(await service.getLatestTransactionsByAddress("akash1test123", 5)).toEqual(transactions);
    });

    it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
      const { service, transactionRepository, chainIndexerAddressTransactions } = setup({
        delegated: ["addressTransactions"],
        chainIndexerOnly: ["addressTransactions"]
      });
      chainIndexerAddressTransactions.getTransactionsByAddress.mockRejectedValue(new Error("chain-indexer is down"));

      await expect(service.getLatestTransactionsByAddress("akash1test123", 5)).rejects.toThrow("chain-indexer is down");
      expect(transactionRepository.findTransactionsByAddress).not.toHaveBeenCalled();
    });
  });

  function createAddressTransaction(): GetAddressTransactionsResponse["results"][number] {
    return {
      height: faker.number.int({ min: 1, max: 30_000_000 }),
      datetime: faker.date.past().toISOString(),
      hash: faker.string.hexadecimal({ length: 64, prefix: "" }).toUpperCase(),
      isSuccess: true,
      error: null,
      gasUsed: faker.number.int({ min: 1, max: 500_000 }),
      gasWanted: faker.number.int({ min: 1, max: 500_000 }),
      fee: faker.number.int({ min: 1, max: 20_000 }),
      memo: null,
      isSigner: true,
      messages: []
    };
  }

  function setup(input: { delegated?: DelegatedEndpoint[]; chainIndexerOnly?: DelegatedEndpoint[] } = {}) {
    MemoryCacheEngine.clearAllCaches();

    const transactionRepository = mock<TransactionRepository>();
    const chainIndexerDelegation = mock<ChainIndexerDelegationService>();
    chainIndexerDelegation.isEnabled.mockImplementation(endpoint => (input.delegated ?? []).includes(endpoint));
    chainIndexerDelegation.isChainIndexerOnly.mockImplementation(endpoint => (input.chainIndexerOnly ?? []).includes(endpoint));
    const chainIndexerTransactions = mock<ChainIndexerTransactionsService>();
    const chainIndexerAddressTransactions = mock<ChainIndexerAddressTransactionsService>();
    const service = new TransactionService(transactionRepository, chainIndexerDelegation, chainIndexerTransactions, chainIndexerAddressTransactions);

    return { service, transactionRepository, chainIndexerTransactions, chainIndexerAddressTransactions };
  }
});
