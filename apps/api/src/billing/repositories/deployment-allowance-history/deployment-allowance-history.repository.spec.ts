import type { Sequelize } from "sequelize";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import type { ChainIndexerGrantChangesService } from "@src/chain-indexer/services/grant-changes/chain-indexer-grant-changes.service";
import type { AllowanceChange } from "./deployment-allowance-history.repository";
import { DeploymentAllowanceHistoryRepository } from "./deployment-allowance-history.repository";

const QUERY = {
  granter: "akash1granter",
  grantee: "akash1grantee",
  msgTypeUrl: "/akash.escrow.v1.MsgAccountDeposit",
  afterHeight: 100,
  before: { height: 130, txIndex: 2 }
};
const LEGACY_CHANGES: AllowanceChange[] = [
  { height: 120, txIndex: 0, msgIndex: 0, type: QUERY.msgTypeUrl, data: new Uint8Array([1]), spentByGranter: ["9uact"], receivedByGranter: [] }
];
const DELEGATED_CHANGES: AllowanceChange[] = [
  { height: 121, txIndex: 1, msgIndex: 0, type: QUERY.msgTypeUrl, data: new Uint8Array(), spentByGranter: ["7uact"], receivedByGranter: [] }
];
const EARLIER = new Date("2026-12-01T00:09:00Z");
const LATER = new Date("2026-12-01T00:10:00Z");

describe(DeploymentAllowanceHistoryRepository.name, () => {
  describe("when grant changes are not delegated", () => {
    it("reads the transaction, the changes and the tip from the legacy database", async () => {
      const { repository, chainDb, chainIndexerGrantChanges } = setup({ delegated: false });

      chainDb.query.mockResolvedValueOnce([{ height: 130, txIndex: 2, hasProcessingError: true }] as never);
      expect(await repository.findTx("AB12")).toEqual({ height: 130, txIndex: 2, isSucceeded: false });

      chainDb.query.mockResolvedValueOnce(LEGACY_CHANGES as never);
      expect(await repository.findChanges(QUERY)).toBe(LEGACY_CHANGES);

      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);
      expect(await repository.findLatestBlockTime()).toEqual(LATER);

      expect(chainIndexerGrantChanges.findTx).not.toHaveBeenCalled();
      expect(chainIndexerGrantChanges.findChanges).not.toHaveBeenCalled();
      expect(chainIndexerGrantChanges.findTipTime).not.toHaveBeenCalled();
    });

    it("returns no transaction and no tip while the legacy database has neither", async () => {
      const { repository, chainDb } = setup({ delegated: false });
      chainDb.query.mockResolvedValue([] as never);

      expect(await repository.findTx("AB12")).toBeUndefined();
      expect(await repository.findLatestBlockTime()).toBeUndefined();
    });
  });

  describe("when grant changes are delegated", () => {
    it("reads the transaction and the changes from chain-indexer", async () => {
      const { repository, chainDb, chainIndexerDelegation, chainIndexerGrantChanges } = setup({ delegated: true });
      chainIndexerGrantChanges.findTx.mockResolvedValue({ height: 130, txIndex: 2, isSucceeded: true });
      chainIndexerGrantChanges.findChanges.mockResolvedValue(DELEGATED_CHANGES);

      expect(await repository.findTx("CD34")).toEqual({ height: 130, txIndex: 2, isSucceeded: true });
      expect(await repository.findChanges(QUERY)).toBe(DELEGATED_CHANGES);

      expect(chainIndexerDelegation.isEnabled).toHaveBeenCalledWith("grantChanges");
      expect(chainIndexerGrantChanges.findTx).toHaveBeenCalledWith("CD34");
      expect(chainIndexerGrantChanges.findChanges).toHaveBeenCalledWith(QUERY);
      expect(chainDb.query).not.toHaveBeenCalled();
    });

    it("keeps a transaction chain-indexer has not indexed as not found instead of asking the legacy database", async () => {
      const { repository, chainDb, chainIndexerGrantChanges } = setup({ delegated: true });
      chainIndexerGrantChanges.findTx.mockResolvedValue(undefined);

      expect(await repository.findTx("CD34")).toBeUndefined();
      expect(chainDb.query).not.toHaveBeenCalled();
    });

    it("falls back to the legacy database for the transaction when chain-indexer fails", async () => {
      const { repository, chainDb, chainIndexerGrantChanges } = setup({ delegated: true });
      chainIndexerGrantChanges.findTx.mockRejectedValue(new Error("chain-indexer is down"));
      chainDb.query.mockResolvedValueOnce([{ height: 130, txIndex: 2, hasProcessingError: false }] as never);

      expect(await repository.findTx("AB12")).toEqual({ height: 130, txIndex: 2, isSucceeded: true });
    });

    it("falls back to the legacy database for the changes when chain-indexer fails and the legacy database holds the transaction's block", async () => {
      const { repository, chainDb, chainIndexerGrantChanges } = setup({ delegated: true });
      chainIndexerGrantChanges.findChanges.mockRejectedValue(new Error("chain-indexer is down"));
      chainDb.query.mockResolvedValueOnce([{}] as never).mockResolvedValueOnce(LEGACY_CHANGES as never);

      expect(await repository.findChanges(QUERY)).toBe(LEGACY_CHANGES);
      expect(chainDb.query.mock.calls[0][1]).toEqual(expect.objectContaining({ replacements: { height: 130 } }));
    });

    it("fails with chain-indexer's error when the legacy database does not hold the transaction's block yet", async () => {
      const { repository, chainDb, chainIndexerGrantChanges } = setup({ delegated: true });
      const failure = new Error("chain-indexer is down");
      chainIndexerGrantChanges.findChanges.mockRejectedValue(failure);
      chainDb.query.mockResolvedValueOnce([] as never);

      await expect(repository.findChanges(QUERY)).rejects.toBe(failure);
      expect(chainDb.query).toHaveBeenCalledTimes(1);
    });

    it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
      const { repository, chainDb, chainIndexerGrantChanges } = setup({ delegated: true, chainIndexerOnly: true });
      const failure = new Error("chain-indexer is down");
      chainIndexerGrantChanges.findTx.mockRejectedValue(failure);
      chainIndexerGrantChanges.findChanges.mockRejectedValue(failure);

      await expect(repository.findTx("AB12")).rejects.toBe(failure);
      await expect(repository.findChanges(QUERY)).rejects.toBe(failure);
      expect(chainDb.query).not.toHaveBeenCalled();
    });

    it("returns the earlier of the two tips, whichever source is behind", async () => {
      const { repository, chainDb, chainIndexerGrantChanges } = setup({ delegated: true });

      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);
      chainIndexerGrantChanges.findTipTime.mockResolvedValueOnce(EARLIER);
      expect(await repository.findLatestBlockTime()).toEqual(EARLIER);

      chainDb.query.mockResolvedValueOnce([{ datetime: EARLIER }] as never);
      chainIndexerGrantChanges.findTipTime.mockResolvedValueOnce(LATER);
      expect(await repository.findLatestBlockTime()).toEqual(EARLIER);

      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);
      chainIndexerGrantChanges.findTipTime.mockResolvedValueOnce(LATER);
      expect(await repository.findLatestBlockTime()).toEqual(LATER);
    });

    it("returns no tip while either source has none or chain-indexer cannot tell its own", async () => {
      const { repository, chainDb, chainIndexerGrantChanges } = setup({ delegated: true });

      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);
      chainIndexerGrantChanges.findTipTime.mockResolvedValueOnce(undefined);
      expect(await repository.findLatestBlockTime()).toBeUndefined();

      chainDb.query.mockResolvedValueOnce([] as never);
      chainIndexerGrantChanges.findTipTime.mockResolvedValueOnce(LATER);
      expect(await repository.findLatestBlockTime()).toBeUndefined();

      chainDb.query.mockResolvedValueOnce([{ datetime: LATER }] as never);
      chainIndexerGrantChanges.findTipTime.mockRejectedValueOnce(new Error("chain-indexer is down"));
      expect(await repository.findLatestBlockTime()).toBeUndefined();
    });
  });

  function setup(input: { delegated: boolean; chainIndexerOnly?: boolean }) {
    const chainDb = mock<Sequelize>();
    const chainIndexerDelegation = mock<ChainIndexerDelegationService>();
    chainIndexerDelegation.isEnabled.mockImplementation(endpoint => input.delegated && endpoint === "grantChanges");
    chainIndexerDelegation.isChainIndexerOnly.mockImplementation(endpoint => !!input.chainIndexerOnly && endpoint === "grantChanges");
    const chainIndexerGrantChanges = mock<ChainIndexerGrantChangesService>();
    const repository = new DeploymentAllowanceHistoryRepository(chainDb, chainIndexerDelegation, chainIndexerGrantChanges);

    return { repository, chainDb, chainIndexerDelegation, chainIndexerGrantChanges };
  }
});
