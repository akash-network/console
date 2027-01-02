import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { AddressController } from "@src/address/controllers/address/address.controller";
import type { GetAddressTransactionsResponse } from "@src/address/http-schemas/address.schema";
import type { AddressService } from "@src/address/services/address/address.service";
import type { ChainIndexerAddressTransactionsService } from "@src/chain-indexer/services/address-transactions/chain-indexer-address-transactions.service";
import type { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import type { TransactionService } from "@src/transaction/services/transaction/transaction.service";

describe(AddressController.name, () => {
  describe("getTransactions", () => {
    it("serves the page from chain-indexer when the endpoint is delegated", async () => {
      const { controller, chainIndexerTransactions, transactionService, delegated } = setup({ delegated: true });

      const result = await controller.getTransactions({ address: "akash1a", skip: 10, limit: 5 });

      expect(result).toBe(delegated);
      expect(chainIndexerTransactions.getTransactionsByAddress).toHaveBeenCalledWith("akash1a", 10, 5);
      expect(transactionService.getTransactionsByAddress).not.toHaveBeenCalled();
    });

    it("falls back to the legacy indexer when chain-indexer fails while the endpoint is delegated", async () => {
      const { controller, chainIndexerTransactions, transactionService, legacy } = setup({ delegated: true });
      chainIndexerTransactions.getTransactionsByAddress.mockRejectedValue(new Error("chain-indexer unavailable"));

      const result = await controller.getTransactions({ address: "akash1a", skip: 10, limit: 5 });

      expect(result).toBe(legacy);
      expect(transactionService.getTransactionsByAddress).toHaveBeenCalledWith("akash1a", 10, 5);
    });

    it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
      const { controller, chainIndexerTransactions, transactionService } = setup({ delegated: true, chainIndexerOnly: true });
      chainIndexerTransactions.getTransactionsByAddress.mockRejectedValue(new Error("chain-indexer unavailable"));

      await expect(controller.getTransactions({ address: "akash1a", skip: 10, limit: 5 })).rejects.toThrow("chain-indexer unavailable");
      expect(transactionService.getTransactionsByAddress).not.toHaveBeenCalled();
    });

    it("serves a skip of up to 10,000 from chain-indexer while the endpoint is delegated", async () => {
      const { controller, chainIndexerTransactions, delegated } = setup({ delegated: true });

      const result = await controller.getTransactions({ address: "akash1a", skip: 10_000, limit: 5 });

      expect(result).toBe(delegated);
      expect(chainIndexerTransactions.getTransactionsByAddress).toHaveBeenCalledWith("akash1a", 10_000, 5);
    });

    it("rejects a deeper skip with a 400 while the endpoint is delegated, without falling back to the legacy indexer", async () => {
      const { controller, chainIndexerTransactions, transactionService } = setup({ delegated: true });

      await expect(controller.getTransactions({ address: "akash1a", skip: 10_001, limit: 5 })).rejects.toMatchObject({
        status: 400,
        message: "skip must be at most 10000"
      });
      expect(chainIndexerTransactions.getTransactionsByAddress).not.toHaveBeenCalled();
      expect(transactionService.getTransactionsByAddress).not.toHaveBeenCalled();
    });

    it("serves a skip of up to 10,000 from the legacy indexer when the endpoint is not delegated", async () => {
      const { controller, transactionService, legacy } = setup({ delegated: false });

      const result = await controller.getTransactions({ address: "akash1a", skip: 10_000, limit: 5 });

      expect(result).toBe(legacy);
      expect(transactionService.getTransactionsByAddress).toHaveBeenCalledWith("akash1a", 10_000, 5);
    });

    it("rejects a deeper skip with a 400 when the endpoint is not delegated", async () => {
      const { controller, transactionService } = setup({ delegated: false });

      await expect(controller.getTransactions({ address: "akash1a", skip: 10_001, limit: 5 })).rejects.toMatchObject({
        status: 400,
        message: "skip must be at most 10000"
      });
      expect(transactionService.getTransactionsByAddress).not.toHaveBeenCalled();
    });

    it("serves the page from the legacy indexer when the endpoint is not delegated", async () => {
      const { controller, chainIndexerTransactions, transactionService, legacy } = setup({ delegated: false });

      const result = await controller.getTransactions({ address: "akash1a", skip: 10, limit: 5 });

      expect(result).toBe(legacy);
      expect(transactionService.getTransactionsByAddress).toHaveBeenCalledWith("akash1a", 10, 5);
      expect(chainIndexerTransactions.getTransactionsByAddress).not.toHaveBeenCalled();
    });
  });

  function setup(input: { delegated: boolean; chainIndexerOnly?: boolean }) {
    const legacy: GetAddressTransactionsResponse = { results: [], hasMore: false };
    const delegated: GetAddressTransactionsResponse = { results: [], hasMore: true };
    const addressService = mock<AddressService>();
    const transactionService = mock<TransactionService>();
    transactionService.getTransactionsByAddress.mockResolvedValue(legacy);
    const chainIndexerTransactions = mock<ChainIndexerAddressTransactionsService>();
    chainIndexerTransactions.getTransactionsByAddress.mockResolvedValue(delegated);
    const delegation = mock<ChainIndexerDelegationService>();
    delegation.isEnabled.mockReturnValue(input.delegated);
    delegation.isChainIndexerOnly.calledWith("addressTransactions").mockReturnValue(input.chainIndexerOnly ?? false);
    const controller = new AddressController(addressService, transactionService, delegation, chainIndexerTransactions);
    return { controller, transactionService, chainIndexerTransactions, legacy, delegated };
  }
});
