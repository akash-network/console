import { makeSignDoc as makeAminoSignDoc, serializeSignDoc } from "@cosmjs/amino";
import { Bip39, Random, Secp256k1, Secp256k1Signature, sha256 } from "@cosmjs/crypto";
import { fromBase64, toBase64, toUtf8 } from "@cosmjs/encoding";
import { makeSignBytes, makeSignDoc } from "@cosmjs/proto-signing";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { SeedDecrypter } from "@src/lib/seed-decrypter/kms-seed-decrypter";
import { Wallet } from "@src/lib/wallet/wallet";
import type { LoggerService } from "@src/providers/logging.provider";
import type { AppConfigService } from "@src/services/app-config/app-config.service";
import { DerivationSeedService } from "@src/services/derivation-seed/derivation-seed.service";
import { DerivedKeyService } from "@src/services/derived-key/derived-key.service";
import { type DerivedSigningKey, KeyServiceWallet, type TransactionCheckingKey, type UnsignedTransaction } from "./key-service-wallet";

const DERIVATION_INDEX = 6;

describe(KeyServiceWallet.name, () => {
  describe("getAccounts", () => {
    it("gives the address and public key of the wallet derived in process from the same seed", async () => {
      const { wallet, seedWallet } = setup();

      await expect(wallet.getAccounts()).resolves.toEqual(await seedWallet.getAccounts());
      await expect(wallet.getFirstAddress()).resolves.toBe(await seedWallet.getFirstAddress());
    });

    it("asks the key service for the public key once", async () => {
      const { wallet, key } = setup();

      await wallet.getAccounts();
      await wallet.getFirstAddress();
      await wallet.signDirect(await wallet.getFirstAddress(), transactionSignDoc());

      expect(key.getCompressedPublicKey).toHaveBeenCalledTimes(1);
    });
  });

  describe("signDirect", () => {
    it("signs a transaction exactly as the wallet derived in process signs it", async () => {
      const { wallet, seedWallet, key } = setup();
      const address = await seedWallet.getFirstAddress();
      const doc = transactionSignDoc();

      const response = await wallet.signDirect(address, doc);

      expect(response).toEqual(await seedWallet.signDirect(address, doc));
      expect(response.signed).toBe(doc);
      expect(key.signSha256Digest).toHaveBeenCalledExactlyOnceWith(sha256(makeSignBytes(doc)));
    });

    it("refuses to sign for an address that is not the wallet\x27s", async () => {
      const { wallet, key } = setup();
      const otherAddress = await new Wallet().getFirstAddress();

      await expect(wallet.signDirect(otherAddress, transactionSignDoc())).rejects.toThrow(`Address ${otherAddress} not found in wallet`);

      expect(key.signSha256Digest).not.toHaveBeenCalled();
    });

    it("refuses a signature the key service made with another wallet\x27s key", async () => {
      const { wallet, seedWallet } = setup({ signsAtIndex: DERIVATION_INDEX + 1 });

      await expect(wallet.signDirect(await seedWallet.getFirstAddress(), transactionSignDoc())).rejects.toThrow(
        "The key service returned a signature that does not verify against this wallet\x27s public key"
      );
    });
  });

  describe("signAmino", () => {
    it("signs a provider token\x27s sign doc exactly as the wallet derived in process signs it", async () => {
      const { wallet, seedWallet, key } = setup();
      const address = await seedWallet.getFirstAddress();
      const doc = tokenSignDoc(address);

      const response = await wallet.signAmino(address, doc);

      expect(response).toEqual(await seedWallet.signAmino(address, doc));
      expect(response.signed).toBe(doc);
      expect(key.signSha256Digest).toHaveBeenCalledExactlyOnceWith(sha256(serializeSignDoc(doc)));
    });

    it("returns a signature that verifies against the wallet\x27s public key", async () => {
      const { wallet } = setup();
      const [{ address, pubkey }] = await wallet.getAccounts();
      const doc = tokenSignDoc(address);

      const { signature } = await wallet.signAmino(address, doc);

      expect(fromBase64(signature.pub_key.value)).toEqual(pubkey);
      expect(await Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(fromBase64(signature.signature)), sha256(serializeSignDoc(doc)), pubkey)).toBe(
        true
      );
    });

    it("refuses to sign for an address that is not the wallet\x27s", async () => {
      const { wallet, key } = setup();
      const otherAddress = await new Wallet().getFirstAddress();

      await expect(wallet.signAmino(otherAddress, tokenSignDoc(otherAddress))).rejects.toThrow(`Address ${otherAddress} not found in wallet`);

      expect(key.signSha256Digest).not.toHaveBeenCalled();
    });

    it("refuses a signature the key service made with another wallet\x27s key", async () => {
      const { wallet, seedWallet } = setup({ signsAtIndex: DERIVATION_INDEX + 1 });
      const address = await seedWallet.getFirstAddress();

      await expect(wallet.signAmino(address, tokenSignDoc(address))).rejects.toThrow(
        "The key service returned a signature that does not verify against this wallet\x27s public key"
      );
    });
  });

  describe("when the key service checks transactions", () => {
    it("signs a transaction exactly as the wallet derived in process signs it, by handing the key service the whole transaction", async () => {
      const { wallet, seedWallet, key } = setupChecking();
      const address = await seedWallet.getFirstAddress();
      const doc = transactionSignDoc(9007199254740993n);

      const response = await wallet.signDirect(address, doc);

      expect(response).toEqual(await seedWallet.signDirect(address, doc));
      expect(response.signed).toBe(doc);
      expect(key.signTransaction).toHaveBeenCalledExactlyOnceWith({
        chainId: "akashnet-2",
        accountNumber: "9007199254740993",
        bodyBytes: doc.bodyBytes,
        authInfoBytes: doc.authInfoBytes
      });
    });

    it("gives the address and public key of the wallet derived in process from the same seed", async () => {
      const { wallet, seedWallet } = setupChecking();

      await expect(wallet.getAccounts()).resolves.toEqual(await seedWallet.getAccounts());
    });

    it("refuses to sign a transaction for an address that is not the wallet's, without asking the key service", async () => {
      const { wallet, key } = setupChecking();
      const otherAddress = await new Wallet().getFirstAddress();

      await expect(wallet.signDirect(otherAddress, transactionSignDoc())).rejects.toThrow(`Address ${otherAddress} not found in wallet`);

      expect(key.signTransaction).not.toHaveBeenCalled();
    });

    it("refuses a signature the key service made with another wallet's key", async () => {
      const { wallet, seedWallet } = setupChecking({ signsAtIndex: DERIVATION_INDEX + 1 });

      await expect(wallet.signDirect(await seedWallet.getFirstAddress(), transactionSignDoc())).rejects.toThrow(
        "The key service returned a signature that does not verify against this wallet's public key"
      );
    });

    it("refuses a signature the key service made over another transaction", async () => {
      const { wallet, seedWallet } = setupChecking({ signsChainId: "sandbox-2" });

      await expect(wallet.signDirect(await seedWallet.getFirstAddress(), transactionSignDoc())).rejects.toThrow(
        "The key service returned a signature that does not verify against this wallet's public key"
      );
    });

    it("signs no amino document, and asks the key service for nothing", async () => {
      const { wallet, seedWallet, key } = setupChecking();
      const address = await seedWallet.getFirstAddress();

      await expect(wallet.signAmino(address, tokenSignDoc(address))).rejects.toThrow(
        "The key service signs transactions it has checked and takes no digest, so this wallet signs no amino document"
      );

      expect(key.signTransaction).not.toHaveBeenCalled();
      expect(key.getCompressedPublicKey).not.toHaveBeenCalled();
    });
  });

  function transactionSignDoc(accountNumber: number | bigint = 7) {
    return { ...makeSignDoc(Random.getBytes(48), Random.getBytes(24), "akashnet-2", 0), accountNumber: BigInt(accountNumber) };
  }

  function tokenSignDoc(signer: string) {
    const signedData = { type: "sign/MsgSignData", value: { signer, data: toBase64(toUtf8("header.payload")) } };

    return makeAminoSignDoc([signedData], { gas: "0", amount: [] }, "", "", "0", "0");
  }

  function setupChecking(input: { signsAtIndex?: number; signsChainId?: string } = {}) {
    const { keyService, seedWallet } = setupKeyService();
    const key = {
      getCompressedPublicKey: vi.fn(() => keyService.getCompressedPublicKey({ derivationIndex: DERIVATION_INDEX, seedVersion: "v2" })),
      signTransaction: vi.fn(({ chainId, accountNumber, bodyBytes, authInfoBytes }: UnsignedTransaction) =>
        keyService.signSha256Digest(
          { derivationIndex: input.signsAtIndex ?? DERIVATION_INDEX, seedVersion: "v2" },
          sha256(makeSignBytes({ bodyBytes, authInfoBytes, chainId: input.signsChainId ?? chainId, accountNumber: BigInt(accountNumber) }))
        )
      )
    } satisfies TransactionCheckingKey;

    return { wallet: new KeyServiceWallet(key), key, seedWallet };
  }

  function setup(input: { signsAtIndex?: number } = {}) {
    const { keyService, seedWallet } = setupKeyService();
    const key = {
      getCompressedPublicKey: vi.fn(() => keyService.getCompressedPublicKey({ derivationIndex: DERIVATION_INDEX, seedVersion: "v2" })),
      signSha256Digest: vi.fn((digest: Uint8Array) =>
        keyService.signSha256Digest({ derivationIndex: input.signsAtIndex ?? DERIVATION_INDEX, seedVersion: "v2" }, digest)
      )
    } satisfies DerivedSigningKey;

    return { wallet: new KeyServiceWallet(key), key, seedWallet };
  }

  function setupKeyService() {
    const seedPhrase = Bip39.encode(Random.getBytes(32)).toString();
    const config = mock<AppConfigService>();
    config.get.mockImplementation(
      ((setting: string) => ({ DERIVATION_WALLET_MNEMONIC_V2: seedPhrase, DERIVATION_WALLET_SEEDS_ENCRYPTED: {} })[setting]) as AppConfigService["get"]
    );

    return {
      keyService: new DerivedKeyService(new DerivationSeedService(config, () => mock<SeedDecrypter>(), mock<LoggerService>())),
      seedWallet: new Wallet(seedPhrase, DERIVATION_INDEX)
    };
  }
});
