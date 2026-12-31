import type { Sequelize } from "sequelize";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import type { ChainIndexerOwnerWalletFreezesService } from "@src/chain-indexer/services/owner-wallet-freezes/chain-indexer-owner-wallet-freezes.service";
import { OwnerFreezeRepository } from "./owner-freeze.repository";

const HEIGHTS = { firstHeight: 100, lastHeight: 200 };

describe(OwnerFreezeRepository.name, () => {
  it("counts in the legacy database when owner wallet freezes are not delegated", async () => {
    const { repository, chainDb, chainIndexerOwnerWalletFreezes } = setup({ delegated: false });
    chainDb.query.mockResolvedValueOnce([{ count: "3" }] as never);

    expect(await repository.countBetweenHeights(HEIGHTS)).toBe(3);
    expect(chainIndexerOwnerWalletFreezes.countBetweenHeights).not.toHaveBeenCalled();
  });

  it("serves chain-indexer's count when owner wallet freezes are delegated", async () => {
    const { repository, chainDb, chainIndexerDelegation, chainIndexerOwnerWalletFreezes } = setup({ delegated: true });
    chainIndexerOwnerWalletFreezes.countBetweenHeights.mockResolvedValue(5);

    expect(await repository.countBetweenHeights(HEIGHTS)).toBe(5);
    expect(chainIndexerDelegation.isEnabled).toHaveBeenCalledWith("ownerWalletFreezes");
    expect(chainIndexerOwnerWalletFreezes.countBetweenHeights).toHaveBeenCalledWith(HEIGHTS);
    expect(chainDb.query).not.toHaveBeenCalled();
  });

  it("serves a delegated count of zero without asking the legacy database", async () => {
    const { repository, chainDb, chainIndexerOwnerWalletFreezes } = setup({ delegated: true });
    chainIndexerOwnerWalletFreezes.countBetweenHeights.mockResolvedValue(0);

    expect(await repository.countBetweenHeights(HEIGHTS)).toBe(0);
    expect(chainDb.query).not.toHaveBeenCalled();
  });

  it("falls back to the legacy database when chain-indexer fails", async () => {
    const { repository, chainDb, chainIndexerOwnerWalletFreezes } = setup({ delegated: true });
    chainIndexerOwnerWalletFreezes.countBetweenHeights.mockRejectedValue(new Error("chain-indexer is down"));
    chainDb.query.mockResolvedValueOnce([{ count: "2" }] as never);

    expect(await repository.countBetweenHeights(HEIGHTS)).toBe(2);
  });

  it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
    const { repository, chainDb, chainIndexerOwnerWalletFreezes } = setup({ delegated: true, chainIndexerOnly: true });
    chainIndexerOwnerWalletFreezes.countBetweenHeights.mockRejectedValue(new Error("chain-indexer is down"));

    await expect(repository.countBetweenHeights(HEIGHTS)).rejects.toThrow("chain-indexer is down");
    expect(chainDb.query).not.toHaveBeenCalled();
  });

  function setup(input: { delegated: boolean; chainIndexerOnly?: boolean }) {
    const chainDb = mock<Sequelize>();
    const chainIndexerDelegation = mock<ChainIndexerDelegationService>();
    chainIndexerDelegation.isEnabled.mockImplementation(endpoint => input.delegated && endpoint === "ownerWalletFreezes");
    chainIndexerDelegation.isChainIndexerOnly.mockImplementation(endpoint => !!input.chainIndexerOnly && endpoint === "ownerWalletFreezes");
    const chainIndexerOwnerWalletFreezes = mock<ChainIndexerOwnerWalletFreezesService>();
    const repository = new OwnerFreezeRepository(chainDb, chainIndexerDelegation, chainIndexerOwnerWalletFreezes);

    return { repository, chainDb, chainIndexerDelegation, chainIndexerOwnerWalletFreezes };
  }
});
