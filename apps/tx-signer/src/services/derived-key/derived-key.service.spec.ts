import { Bip39, Random, Secp256k1, Secp256k1Signature, sha256 } from "@cosmjs/crypto";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { SeedDecrypter } from "@src/lib/seed-decrypter/kms-seed-decrypter";
import { Wallet } from "@src/lib/wallet/wallet";
import type { LoggerService } from "@src/providers/logging.provider";
import type { AppConfigService } from "@src/services/app-config/app-config.service";
import { DerivationSeedService } from "@src/services/derivation-seed/derivation-seed.service";
import { DerivedKeyService } from "./derived-key.service";

const SECP256K1_HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

describe(DerivedKeyService.name, () => {
  describe("getCompressedPublicKey", () => {
    it("answers the 33-byte public key of the wallet at that index and seed version", async () => {
      const { service, seeds } = setup();

      const publicKey = await service.getCompressedPublicKey({ derivationIndex: 5, seedVersion: "v2" });

      expect(publicKey).toHaveLength(33);
      expect(publicKey).toEqual((await new Wallet(seeds.v2, 5).getAccounts())[0].pubkey);
    });

    it("answers the public key of a wallet whose seed only answers addresses", async () => {
      const { service, seeds } = setup();

      await expect(service.getCompressedPublicKey({ derivationIndex: 5, seedVersion: "v1" })).resolves.toEqual(
        (await new Wallet(seeds.v1, 5).getAccounts())[0].pubkey
      );
    });
  });

  describe("signSha256Digest", () => {
    it("signs the digest with the key of the wallet at that index, as r then s", async () => {
      const { service } = setup();
      const key = { derivationIndex: 5, seedVersion: "v2" };
      const digest = sha256(Random.getBytes(64));

      const signature = await service.signSha256Digest(key, digest);

      expect(signature).toHaveLength(64);
      const publicKey = await service.getCompressedPublicKey(key);
      expect(await Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(signature), digest, publicKey)).toBe(true);
    });

    it("signs with the lower of the two valid s values, the only one the chain accepts", async () => {
      const { service } = setup();

      for (const derivationIndex of [0, 1, 2, 3, 4, 5, 6, 7]) {
        const signature = await service.signSha256Digest({ derivationIndex, seedVersion: "v2" }, sha256(Random.getBytes(64)));

        expect(BigInt(`0x${Buffer.from(signature.slice(32)).toString("hex")}`) <= SECP256K1_HALF_ORDER).toBe(true);
      }
    });

    it("signs with the key of the index asked for and no other", async () => {
      const { service } = setup();
      const digest = sha256(Random.getBytes(64));

      const signature = await service.signSha256Digest({ derivationIndex: 5, seedVersion: "v2" }, digest);

      const otherPublicKey = await service.getCompressedPublicKey({ derivationIndex: 6, seedVersion: "v2" });
      expect(await Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(signature), digest, otherPublicKey)).toBe(false);
    });

    it("refuses with 403 to sign with a seed that only answers addresses", async () => {
      const { service } = setup();

      await expect(service.signSha256Digest({ derivationIndex: 5, seedVersion: "v1" }, sha256(Random.getBytes(64)))).rejects.toMatchObject({
        status: 403,
        message: "Derivation seed v1 only answers addresses, so nothing is signed with it"
      });
    });
  });

  function setup() {
    const seeds = { v1: Bip39.encode(Random.getBytes(32)).toString(), v2: Bip39.encode(Random.getBytes(32)).toString() };
    const config = mock<AppConfigService>();
    config.get.mockImplementation(((key: string) => {
      const values: Record<string, unknown> = {
        DERIVATION_WALLET_MNEMONIC_V1: seeds.v1,
        DERIVATION_WALLET_MNEMONIC_V2: seeds.v2,
        DERIVATION_WALLET_SEEDS_ENCRYPTED: {}
      };

      return values[key];
    }) as AppConfigService["get"]);
    const derivationSeedService = new DerivationSeedService(config, () => mock<SeedDecrypter>(), mock<LoggerService>());

    return { service: new DerivedKeyService(derivationSeedService), seeds };
  }
});
