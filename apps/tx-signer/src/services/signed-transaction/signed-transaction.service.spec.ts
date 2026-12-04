import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { FundingControlsDatabase } from "@src/providers/funding-controls-database.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { SignedTransactionRepository } from "@src/repositories/signed-transaction/signed-transaction.repository";
import type { AppConfigService } from "@src/services/app-config/app-config.service";
import { SignedTransactionService } from "./signed-transaction.service";

describe(SignedTransactionService.name, () => {
  describe("record", () => {
    it("stores the hash with the wallet that signed it", async () => {
      const { service, repository } = setup({});

      await service.record("HASH-1", "akash1signer");

      expect(repository.record).toHaveBeenCalledWith("HASH-1", "akash1signer");
    });

    it("stores nothing on a signer that has no database of its own", async () => {
      const { service, repository } = setup({ isConfigured: false });

      await expect(service.record("HASH-1", "akash1signer")).resolves.toBeUndefined();

      expect(repository.record).not.toHaveBeenCalled();
    });

    it("passes on a failure to store, so the caller decides what an unrecorded transaction means", async () => {
      const { service, repository } = setup({});
      const failure = new Error("connection refused");
      repository.record.mockRejectedValue(failure);

      await expect(service.record("HASH-1", "akash1signer")).rejects.toBe(failure);
    });
  });

  describe("findUnrecorded", () => {
    it("answers the hashes it holds no record of, in the order they were asked", async () => {
      const { service, repository } = setup({ recorded: ["HASH-2"] });

      await expect(service.findUnrecorded(["HASH-3", "HASH-2", "HASH-1"])).resolves.toEqual(["HASH-3", "HASH-1"]);

      expect(repository.findRecorded).toHaveBeenCalledWith(["HASH-3", "HASH-2", "HASH-1"]);
    });

    it("answers nothing when every hash is on record", async () => {
      const { service } = setup({ recorded: ["HASH-1", "HASH-2"] });

      await expect(service.findUnrecorded(["HASH-1", "HASH-2"])).resolves.toEqual([]);
    });

    it("forgets records older than the days it is set to remember", async () => {
      const { service, repository } = setup({ retentionDays: 45 });

      await service.findUnrecorded(["HASH-1"]);

      expect(repository.deleteSignedBefore).toHaveBeenCalledWith(45);
    });

    it("still answers when old records cannot be forgotten, and reports why", async () => {
      const { service, repository, logger } = setup({ recorded: ["HASH-1"] });
      const failure = new Error("statement timeout");
      repository.deleteSignedBefore.mockRejectedValue(failure);

      await expect(service.findUnrecorded(["HASH-1", "HASH-2"])).resolves.toEqual(["HASH-2"]);

      expect(logger.error).toHaveBeenCalledWith({ event: "SIGNED_TRANSACTIONS_NOT_PRUNED", error: failure });
    });

    it("refuses with 501 on a signer that has no database of its own, so no record is not mistaken for nothing signed", async () => {
      const { service, repository } = setup({ isConfigured: false });

      await expect(service.findUnrecorded(["HASH-1"])).rejects.toMatchObject({
        status: 501,
        message: "This signer keeps no record of the transactions it signs"
      });

      expect(repository.findRecorded).not.toHaveBeenCalled();
      expect(repository.deleteSignedBefore).not.toHaveBeenCalled();
    });
  });

  function setup(input: { isConfigured?: boolean; recorded?: string[]; retentionDays?: number }) {
    const database = mock<FundingControlsDatabase>({ isConfigured: input.isConfigured ?? true });
    const repository = mock<SignedTransactionRepository>();
    repository.findRecorded.mockResolvedValue(input.recorded ?? []);
    const config = mock<AppConfigService>();
    config.get.mockImplementation(((key: string) => {
      const values: Record<string, unknown> = { SIGNED_TRANSACTION_RETENTION_DAYS: input.retentionDays ?? 30 };

      return values[key];
    }) as AppConfigService["get"]);
    const logger = mock<LoggerService>();
    const service = new SignedTransactionService(database, repository, config, logger);

    return { service, repository, logger };
  }
});
