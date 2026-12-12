import { Random, Secp256k1, sha256 } from "@cosmjs/crypto";
import { DirectSecp256k1Wallet, makeSignBytes, makeSignDoc } from "@cosmjs/proto-signing";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { KeyServiceWallet } from "@src/lib/key-service-wallet/key-service-wallet";
import { Wallet } from "@src/lib/wallet/wallet";
import type { AppConfigService } from "@src/services/app-config/app-config.service";
import type { DerivationSeedService } from "@src/services/derivation-seed/derivation-seed.service";
import type { DerivedKeyClientService } from "@src/services/derived-key-client/derived-key-client.service";
import { DerivedWalletService } from "./derived-wallet.service";

const KEY_SERVICE_URL = "http://tx-signer-key-service:3091";

describe(DerivedWalletService.name, () => {
  describe("when the signer holds the derivation seeds itself", () => {
    it("gives the wallet derived from the seed at that index and version, asking no key service", async () => {
      const { service, derivationSeedService, derivedKeyClient } = await setup();
      const seedWallet = new Wallet();
      derivationSeedService.deriveWallet.mockReturnValue(seedWallet);

      expect(service.getWallet(4, "v3")).toBe(seedWallet);

      expect(derivationSeedService.deriveWallet).toHaveBeenCalledExactlyOnceWith(4, "v3");
      expect(derivedKeyClient.getCompressedPublicKey).not.toHaveBeenCalled();
    });
  });

  describe("when the signer is pointed at a key service", () => {
    it("gives a wallet whose address comes from the key service\x27s public key for that index and version", async () => {
      const { service, derivationSeedService, derivedKeyClient, localAccount } = await setup({ keyServiceUrl: KEY_SERVICE_URL });

      const wallet = service.getWallet(4, "v3");

      expect(wallet).toBeInstanceOf(KeyServiceWallet);
      await expect(wallet.getFirstAddress()).resolves.toBe(localAccount.address);
      expect(derivedKeyClient.getCompressedPublicKey).toHaveBeenCalledExactlyOnceWith({ derivationIndex: 4, seedVersion: "v3" });
      expect(derivationSeedService.deriveWallet).not.toHaveBeenCalled();
    });

    it("has the key service sign with the key of that index and version", async () => {
      const { service, derivedKeyClient, localWallet, localAccount } = await setup({ keyServiceUrl: KEY_SERVICE_URL });
      const doc = makeSignDoc(Random.getBytes(48), Random.getBytes(24), "akashnet-2", 7);

      await expect(service.getWallet(4, "v3").signDirect(localAccount.address, doc)).resolves.toEqual(await localWallet.signDirect(localAccount.address, doc));

      expect(derivedKeyClient.signSha256Digest).toHaveBeenCalledExactlyOnceWith({ derivationIndex: 4, seedVersion: "v3" }, sha256(makeSignBytes(doc)));
    });

    it("asks for the public key of a wallet once, however often the wallet is given", async () => {
      const { service, derivedKeyClient } = await setup({ keyServiceUrl: KEY_SERVICE_URL });

      await service.getWallet(4, "v3").getFirstAddress();
      await service.getWallet(4, "v3").getFirstAddress();

      expect(derivedKeyClient.getCompressedPublicKey).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["another index", 5, "v3"],
      ["another seed version", 4, "v2"]
    ])("asks again for the public key of the wallet at %s", async (_case, derivationIndex, seedVersion) => {
      const { service, derivedKeyClient } = await setup({ keyServiceUrl: KEY_SERVICE_URL });

      await service.getWallet(4, "v3").getFirstAddress();
      await service.getWallet(derivationIndex, seedVersion).getFirstAddress();

      expect(derivedKeyClient.getCompressedPublicKey).toHaveBeenLastCalledWith({ derivationIndex, seedVersion });
      expect(derivedKeyClient.getCompressedPublicKey).toHaveBeenCalledTimes(2);
    });

    it("asks again after the key service failed to answer", async () => {
      const { service, derivedKeyClient, localAccount } = await setup({ keyServiceUrl: KEY_SERVICE_URL });
      derivedKeyClient.getCompressedPublicKey.mockRejectedValueOnce(new Error("The key service that signs for user wallets could not be reached"));

      await expect(service.getWallet(4, "v3").getFirstAddress()).rejects.toThrow("could not be reached");

      await expect(service.getWallet(4, "v3").getFirstAddress()).resolves.toBe(localAccount.address);
    });
  });

  describe("when the key service it is pointed at checks transactions", () => {
    it("hands the key service the whole transaction to sign with the key of that index and version, and no digest", async () => {
      const { service, derivedKeyClient, localWallet, localAccount } = await setup({ keyServiceUrl: KEY_SERVICE_URL, checksTransactions: true });
      const doc = makeSignDoc(Random.getBytes(48), Random.getBytes(24), "akashnet-2", 7);

      await expect(service.getWallet(4, "v3").signDirect(localAccount.address, doc)).resolves.toEqual(await localWallet.signDirect(localAccount.address, doc));

      expect(derivedKeyClient.signTransaction).toHaveBeenCalledExactlyOnceWith(
        { derivationIndex: 4, seedVersion: "v3" },
        { chainId: "akashnet-2", accountNumber: "7", bodyBytes: doc.bodyBytes, authInfoBytes: doc.authInfoBytes }
      );
      expect(derivedKeyClient.signSha256Digest).not.toHaveBeenCalled();
    });

    it("gives a wallet whose address comes from the key service's public key for that index and version", async () => {
      const { service, derivedKeyClient, localAccount } = await setup({ keyServiceUrl: KEY_SERVICE_URL, checksTransactions: true });

      await expect(service.getWallet(4, "v3").getFirstAddress()).resolves.toBe(localAccount.address);

      expect(derivedKeyClient.getCompressedPublicKey).toHaveBeenCalledExactlyOnceWith({ derivationIndex: 4, seedVersion: "v3" });
    });
  });

  async function setup(input: { keyServiceUrl?: string; checksTransactions?: boolean } = {}) {
    const config = mock<AppConfigService>();
    const settings: Record<string, unknown> = {
      DERIVED_KEY_SERVICE_URL: input.keyServiceUrl,
      DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS: input.checksTransactions ?? false
    };
    config.get.mockImplementation(((setting: string) => settings[setting]) as AppConfigService["get"]);
    const derivationSeedService = mock<DerivationSeedService>();
    const privateKey = Random.getBytes(32);
    const localWallet = await DirectSecp256k1Wallet.fromKey(privateKey, "akash");
    const [localAccount] = await localWallet.getAccounts();
    const derivedKeyClient = mock<DerivedKeyClientService>();
    derivedKeyClient.getCompressedPublicKey.mockResolvedValue(localAccount.pubkey);
    const signDigest = async (digest: Uint8Array) => {
      const signature = await Secp256k1.createSignature(digest, privateKey);

      return Uint8Array.from([...signature.r(32), ...signature.s(32)]);
    };
    derivedKeyClient.signSha256Digest.mockImplementation((_key, digest) => signDigest(digest));
    derivedKeyClient.signTransaction.mockImplementation((_key, { chainId, accountNumber, bodyBytes, authInfoBytes }) =>
      signDigest(sha256(makeSignBytes(makeSignDoc(bodyBytes, authInfoBytes, chainId, Number(accountNumber)))))
    );

    return {
      service: new DerivedWalletService(config, derivationSeedService, derivedKeyClient),
      derivationSeedService,
      derivedKeyClient,
      localWallet,
      localAccount
    };
  }
});
