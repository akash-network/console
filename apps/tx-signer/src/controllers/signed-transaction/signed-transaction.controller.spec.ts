import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { SignedTransactionService } from "@src/services/signed-transaction/signed-transaction.service";
import { SignedTransactionController } from "./signed-transaction.controller";

describe(SignedTransactionController.name, () => {
  describe("findUnrecorded", () => {
    it("answers the hashes the signer has no record of signing", async () => {
      const { controller, signedTransactionService } = setup();
      signedTransactionService.findUnrecorded.mockResolvedValue(["HASH-2"]);

      await expect(controller.findUnrecorded({ data: { hashes: ["HASH-1", "HASH-2"] } })).resolves.toEqual({ data: { hashes: ["HASH-2"] } });

      expect(signedTransactionService.findUnrecorded).toHaveBeenCalledWith(["HASH-1", "HASH-2"]);
    });
  });

  function setup() {
    const signedTransactionService = mock<SignedTransactionService>();
    const controller = new SignedTransactionController(signedTransactionService);

    return { controller, signedTransactionService };
  }
});
