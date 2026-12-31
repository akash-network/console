import type { Sequelize } from "sequelize";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import type { ChainIndexerGrantMessagesService } from "@src/chain-indexer/services/grant-messages/chain-indexer-grant-messages.service";
import type { GrantMessage } from "./grant-message.repository";
import { GrantMessageRepository } from "./grant-message.repository";

const HEIGHTS = { firstHeight: 100, lastHeight: 200 };
const LEGACY_GRANTS: GrantMessage[] = [{ height: 120, grantedAt: new Date("2026-12-01T00:01:00Z"), data: new Uint8Array([1]) }];
const DELEGATED_GRANTS: GrantMessage[] = [{ height: 121, grantedAt: new Date("2026-12-01T00:02:00Z"), data: new Uint8Array([2]) }];

describe(GrantMessageRepository.name, () => {
  describe("when grant messages are not delegated", () => {
    it("reads the first height and the grants from the legacy database", async () => {
      const { repository, chainDb, chainIndexerGrantMessages } = setup({ delegated: false });

      chainDb.query.mockResolvedValueOnce([{ height: 42 }] as never);
      expect(await repository.findFirstHeightOf("akash1granter")).toBe(42);

      chainDb.query.mockResolvedValueOnce(LEGACY_GRANTS as never);
      expect(await repository.findBetweenHeights(HEIGHTS)).toBe(LEGACY_GRANTS);

      expect(chainIndexerGrantMessages.findFirstHeightOf).not.toHaveBeenCalled();
      expect(chainIndexerGrantMessages.findBetweenHeights).not.toHaveBeenCalled();
    });

    it("returns no first height for an address the legacy database never saw", async () => {
      const { repository, chainDb } = setup({ delegated: false });
      chainDb.query.mockResolvedValueOnce([{ height: null }] as never);

      expect(await repository.findFirstHeightOf("akash1nobody")).toBeUndefined();
    });
  });

  describe("when grant messages are delegated", () => {
    it("reads the first height and the grants from chain-indexer", async () => {
      const { repository, chainDb, chainIndexerDelegation, chainIndexerGrantMessages } = setup({ delegated: true });
      chainIndexerGrantMessages.findFirstHeightOf.mockResolvedValue(60881);
      chainIndexerGrantMessages.findBetweenHeights.mockResolvedValue(DELEGATED_GRANTS);

      expect(await repository.findFirstHeightOf("akash1granter")).toBe(60881);
      expect(await repository.findBetweenHeights(HEIGHTS)).toBe(DELEGATED_GRANTS);

      expect(chainIndexerDelegation.isEnabled).toHaveBeenCalledWith("grantMessages");
      expect(chainIndexerGrantMessages.findFirstHeightOf).toHaveBeenCalledWith("akash1granter");
      expect(chainIndexerGrantMessages.findBetweenHeights).toHaveBeenCalledWith(HEIGHTS);
      expect(chainDb.query).not.toHaveBeenCalled();
    });

    it("keeps an address chain-indexer never saw as unknown instead of asking the legacy database", async () => {
      const { repository, chainDb, chainIndexerGrantMessages } = setup({ delegated: true });
      chainIndexerGrantMessages.findFirstHeightOf.mockResolvedValue(undefined);

      expect(await repository.findFirstHeightOf("akash1nobody")).toBeUndefined();
      expect(chainDb.query).not.toHaveBeenCalled();
    });

    it("falls back to the legacy database when chain-indexer fails", async () => {
      const { repository, chainDb, chainIndexerGrantMessages } = setup({ delegated: true });
      chainIndexerGrantMessages.findFirstHeightOf.mockRejectedValue(new Error("chain-indexer is down"));
      chainIndexerGrantMessages.findBetweenHeights.mockRejectedValue(new Error("chain-indexer is down"));

      chainDb.query.mockResolvedValueOnce([{ height: 42 }] as never);
      expect(await repository.findFirstHeightOf("akash1granter")).toBe(42);

      chainDb.query.mockResolvedValueOnce(LEGACY_GRANTS as never);
      expect(await repository.findBetweenHeights(HEIGHTS)).toBe(LEGACY_GRANTS);
    });

    it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
      const { repository, chainDb, chainIndexerGrantMessages } = setup({ delegated: true, chainIndexerOnly: true });
      chainIndexerGrantMessages.findFirstHeightOf.mockRejectedValue(new Error("chain-indexer is down"));
      chainIndexerGrantMessages.findBetweenHeights.mockRejectedValue(new Error("chain-indexer is down"));

      await expect(repository.findFirstHeightOf("akash1granter")).rejects.toThrow("chain-indexer is down");
      await expect(repository.findBetweenHeights(HEIGHTS)).rejects.toThrow("chain-indexer is down");
      expect(chainDb.query).not.toHaveBeenCalled();
    });
  });

  function setup(input: { delegated: boolean; chainIndexerOnly?: boolean }) {
    const chainDb = mock<Sequelize>();
    const chainIndexerDelegation = mock<ChainIndexerDelegationService>();
    chainIndexerDelegation.isEnabled.mockImplementation(endpoint => input.delegated && endpoint === "grantMessages");
    chainIndexerDelegation.isChainIndexerOnly.mockImplementation(endpoint => !!input.chainIndexerOnly && endpoint === "grantMessages");
    const chainIndexerGrantMessages = mock<ChainIndexerGrantMessagesService>();
    const repository = new GrantMessageRepository(chainDb, chainIndexerDelegation, chainIndexerGrantMessages);

    return { repository, chainDb, chainIndexerDelegation, chainIndexerGrantMessages };
  }
});
