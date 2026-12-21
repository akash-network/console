import type { Sequelize } from "sequelize";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import type { ChainIndexerDeploymentDepositsService } from "@src/chain-indexer/services/deployment-deposits/chain-indexer-deployment-deposits.service";
import type { DeploymentDeposited } from "./deployment-spend.repository";
import { DeploymentSpendRepository } from "./deployment-spend.repository";

const TOP_UP = { owner: "akash1owner", dseq: "42", amount: "500000", since: new Date("2026-12-01T00:00:00Z"), until: new Date("2026-12-01T00:10:00Z") };
const WINDOW = { owners: ["akash1owner"], from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-02T00:00:00Z") };
const DELEGATED_DEPOSITS: DeploymentDeposited[] = [{ owner: "akash1owner", dseq: "42", kind: "top_up", txHash: "CD34", depositedMicroUsd: "7" }];
const LEGACY_DEPOSITS: DeploymentDeposited[] = [{ owner: "akash1owner", dseq: "42", kind: "top_up", txHash: "AB12", depositedMicroUsd: "9" }];

describe(DeploymentSpendRepository.name, () => {
  describe("when deployment deposits are not delegated", () => {
    it("reads the top-up hashes, the transaction result and the deposits from the legacy database", async () => {
      const { repository, chainDb, chainIndexerDeposits } = setup({ delegated: false });

      chainDb.query.mockResolvedValueOnce([{ txHash: "AB12" }] as never);
      expect(await repository.findTopUpTxHashes(TOP_UP)).toEqual(["AB12"]);

      chainDb.query.mockResolvedValueOnce([{ hasProcessingError: true }] as never);
      expect(await repository.findTxResult("AB12")).toEqual({ isSucceeded: false });

      chainDb.query.mockResolvedValueOnce(LEGACY_DEPOSITS as never);
      expect(await repository.findDeposits(WINDOW)).toBe(LEGACY_DEPOSITS);

      expect(chainIndexerDeposits.findTopUpTxHashes).not.toHaveBeenCalled();
      expect(chainIndexerDeposits.findTxResult).not.toHaveBeenCalled();
      expect(chainIndexerDeposits.findDeposits).not.toHaveBeenCalled();
    });
  });

  describe("when deployment deposits are delegated", () => {
    it("reads the top-up hashes, the transaction result and the deposits from chain-indexer", async () => {
      const { repository, chainDb, chainIndexerDelegation, chainIndexerDeposits } = setup({ delegated: true });
      chainIndexerDeposits.findTopUpTxHashes.mockResolvedValue(["CD34"]);
      chainIndexerDeposits.findTxResult.mockResolvedValue({ isSucceeded: true });
      chainIndexerDeposits.findDeposits.mockResolvedValue(DELEGATED_DEPOSITS);

      expect(await repository.findTopUpTxHashes(TOP_UP)).toEqual(["CD34"]);
      expect(await repository.findTxResult("CD34")).toEqual({ isSucceeded: true });
      expect(await repository.findDeposits(WINDOW)).toBe(DELEGATED_DEPOSITS);

      expect(chainIndexerDelegation.isEnabled).toHaveBeenCalledWith("deploymentDeposits");
      expect(chainIndexerDeposits.findTopUpTxHashes).toHaveBeenCalledWith(TOP_UP);
      expect(chainIndexerDeposits.findTxResult).toHaveBeenCalledWith("CD34");
      expect(chainIndexerDeposits.findDeposits).toHaveBeenCalledWith(WINDOW);
      expect(chainDb.query).not.toHaveBeenCalled();
    });

    it("keeps a transaction chain-indexer has not indexed as not found instead of asking the legacy database", async () => {
      const { repository, chainDb, chainIndexerDeposits } = setup({ delegated: true });
      chainIndexerDeposits.findTxResult.mockResolvedValue(undefined);

      expect(await repository.findTxResult("CD34")).toBeUndefined();
      expect(chainDb.query).not.toHaveBeenCalled();
    });

    it("falls back to the legacy database when chain-indexer fails", async () => {
      const { repository, chainDb, chainIndexerDeposits } = setup({ delegated: true });
      chainIndexerDeposits.findTopUpTxHashes.mockRejectedValue(new Error("chain-indexer is down"));
      chainIndexerDeposits.findTxResult.mockRejectedValue(new Error("chain-indexer is down"));
      chainIndexerDeposits.findDeposits.mockRejectedValue(new Error("chain-indexer is down"));

      chainDb.query.mockResolvedValueOnce([{ txHash: "AB12" }] as never);
      expect(await repository.findTopUpTxHashes(TOP_UP)).toEqual(["AB12"]);

      chainDb.query.mockResolvedValueOnce([{ hasProcessingError: false }] as never);
      expect(await repository.findTxResult("AB12")).toEqual({ isSucceeded: true });

      chainDb.query.mockResolvedValueOnce(LEGACY_DEPOSITS as never);
      expect(await repository.findDeposits(WINDOW)).toBe(LEGACY_DEPOSITS);
    });

    it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
      const { repository, chainDb, chainIndexerDeposits } = setup({ delegated: true, chainIndexerOnly: true });
      chainIndexerDeposits.findTopUpTxHashes.mockRejectedValue(new Error("chain-indexer is down"));
      chainIndexerDeposits.findTxResult.mockRejectedValue(new Error("chain-indexer is down"));
      chainIndexerDeposits.findDeposits.mockRejectedValue(new Error("chain-indexer is down"));

      await expect(repository.findTopUpTxHashes(TOP_UP)).rejects.toThrow("chain-indexer is down");
      await expect(repository.findTxResult("AB12")).rejects.toThrow("chain-indexer is down");
      await expect(repository.findDeposits(WINDOW)).rejects.toThrow("chain-indexer is down");
      expect(chainDb.query).not.toHaveBeenCalled();
    });
  });

  describe("findDepositIndexTip", () => {
    const EARLIER = new Date("2026-12-01T00:09:00Z");
    const LATER = new Date("2026-12-01T00:10:00Z");

    it("returns the legacy tip while deployment deposits are not delegated", async () => {
      const { repository, chainDb, chainIndexerDeposits } = setup({ delegated: false });
      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);

      expect(await repository.findDepositIndexTip()).toEqual({ latestBlockTime: LATER, isRebuilding: false });
      expect(chainIndexerDeposits.findTip).not.toHaveBeenCalled();
    });

    it("returns the earlier of the two tips once delegated, whichever source is behind", async () => {
      const { repository, chainDb, chainIndexerDeposits } = setup({ delegated: true });

      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);
      chainIndexerDeposits.findTip.mockResolvedValueOnce({ time: EARLIER, isRebuilding: false });
      expect(await repository.findDepositIndexTip()).toEqual({ latestBlockTime: EARLIER, isRebuilding: false });

      chainDb.query.mockResolvedValueOnce([{ datetime: EARLIER }] as never);
      chainIndexerDeposits.findTip.mockResolvedValueOnce({ time: LATER, isRebuilding: false });
      expect(await repository.findDepositIndexTip()).toEqual({ latestBlockTime: EARLIER, isRebuilding: false });

      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);
      chainIndexerDeposits.findTip.mockResolvedValueOnce({ time: LATER, isRebuilding: false });
      expect(await repository.findDepositIndexTip()).toEqual({ latestBlockTime: LATER, isRebuilding: false });
    });

    it("tells when chain-indexer is rebuilding its deposits", async () => {
      const { repository, chainDb, chainIndexerDeposits } = setup({ delegated: true });
      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);
      chainIndexerDeposits.findTip.mockResolvedValueOnce({ time: EARLIER, isRebuilding: true });

      expect(await repository.findDepositIndexTip()).toEqual({ latestBlockTime: EARLIER, isRebuilding: true });
    });

    it("returns no tip once delegated while either source has none or chain-indexer cannot tell its own", async () => {
      const { repository, chainDb, chainIndexerDeposits } = setup({ delegated: true });
      const unknownTip = { latestBlockTime: undefined, isRebuilding: false };

      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);
      chainIndexerDeposits.findTip.mockResolvedValueOnce(undefined);
      expect(await repository.findDepositIndexTip()).toEqual(unknownTip);

      chainDb.query.mockResolvedValueOnce([] as never);
      chainIndexerDeposits.findTip.mockResolvedValueOnce({ time: LATER, isRebuilding: true });
      expect(await repository.findDepositIndexTip()).toEqual(unknownTip);

      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);
      chainIndexerDeposits.findTip.mockRejectedValueOnce(new Error("chain-indexer is down"));
      expect(await repository.findDepositIndexTip()).toEqual(unknownTip);
    });
  });

  function setup(input: { delegated: boolean; chainIndexerOnly?: boolean }) {
    const chainDb = mock<Sequelize>();
    const chainIndexerDelegation = mock<ChainIndexerDelegationService>();
    chainIndexerDelegation.isEnabled.mockImplementation(endpoint => input.delegated && endpoint === "deploymentDeposits");
    chainIndexerDelegation.isChainIndexerOnly.mockImplementation(endpoint => !!input.chainIndexerOnly && endpoint === "deploymentDeposits");
    const chainIndexerDeposits = mock<ChainIndexerDeploymentDepositsService>();
    const repository = new DeploymentSpendRepository(chainDb, chainIndexerDelegation, chainIndexerDeposits);

    return { repository, chainDb, chainIndexerDelegation, chainIndexerDeposits };
  }
});
