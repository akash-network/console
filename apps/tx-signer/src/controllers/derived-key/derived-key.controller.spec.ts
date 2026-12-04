import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DerivedKeyService } from "@src/services/derived-key/derived-key.service";
import { DerivedKeyController } from "./derived-key.controller";

describe(DerivedKeyController.name, () => {
  describe("getPublicKey", () => {
    it("answers the public key of the wallet asked for, in base64", async () => {
      const { controller, derivedKeyService } = setup();
      derivedKeyService.getCompressedPublicKey.mockResolvedValue(Uint8Array.from([2, 255, 0, 17]));

      await expect(controller.getPublicKey({ data: { derivationIndex: 4, seedVersion: "v3" } })).resolves.toEqual({ data: { publicKey: "Av8AEQ==" } });

      expect(derivedKeyService.getCompressedPublicKey).toHaveBeenCalledWith({ derivationIndex: 4, seedVersion: "v3" });
    });
  });

  describe("sign", () => {
    it("has the decoded digest signed with the wallet asked for, and answers the signature in base64", async () => {
      const { controller, derivedKeyService } = setup();
      const digest = Buffer.alloc(32, 7);
      derivedKeyService.signSha256Digest.mockResolvedValue(Uint8Array.from([1, 2, 3, 250]));

      await expect(controller.sign({ data: { derivationIndex: 4, seedVersion: "v2", digest: digest.toString("base64") } })).resolves.toEqual({
        data: { signature: "AQID+g==" }
      });

      const [key, signedDigest] = derivedKeyService.signSha256Digest.mock.calls[0];
      expect(key).toEqual({ derivationIndex: 4, seedVersion: "v2" });
      expect(Buffer.from(signedDigest)).toEqual(digest);
    });
  });

  function setup() {
    const derivedKeyService = mock<DerivedKeyService>();

    return { controller: new DerivedKeyController(derivedKeyService), derivedKeyService };
  }
});
