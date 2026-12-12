import type { AminoSignResponse, OfflineAminoSigner, StdSignature, StdSignDoc } from "@cosmjs/amino";
import { encodeSecp256k1Signature, rawSecp256k1PubkeyToRawAddress, serializeSignDoc } from "@cosmjs/amino";
import { Secp256k1, Secp256k1Signature, sha256 } from "@cosmjs/crypto";
import { toBech32 } from "@cosmjs/encoding";
import type { AccountData, DirectSignResponse, OfflineDirectSigner } from "@cosmjs/proto-signing";
import { makeSignBytes } from "@cosmjs/proto-signing";

import { memoizeAsync } from "@src/caching/helpers/helpers";
import { WALLET_ADDRESS_PREFIX } from "@src/lib/wallet/wallet";

/** The key of one user wallet, which stays with the key service that derives it. */
export interface DerivedSigningKey {
  getCompressedPublicKey(): Promise<Uint8Array>;
  /** Resolves to `r` then `s`, 32 bytes each. */
  signSha256Digest(digest: Uint8Array): Promise<Uint8Array>;
}

/** Everything a transaction is signed over, handed whole to a key service that reads it before signing. */
export type UnsignedTransaction = { chainId: string; accountNumber: string; bodyBytes: Uint8Array; authInfoBytes: Uint8Array };

/** The key of one user wallet, held by a key service that signs a transaction it has checked and takes no digest. */
export interface TransactionCheckingKey {
  getCompressedPublicKey(): Promise<Uint8Array>;
  /** Resolves to `r` then `s`, 32 bytes each. */
  signTransaction(transaction: UnsignedTransaction): Promise<Uint8Array>;
}

/** Signs for a user wallet whose key is held by the key service, so this process holds no seed to derive it from. */
export class KeyServiceWallet implements OfflineDirectSigner, OfflineAminoSigner {
  readonly #getAccount = memoizeAsync(async (): Promise<AccountData> => {
    const pubkey = await this.key.getCompressedPublicKey();

    return { address: toBech32(WALLET_ADDRESS_PREFIX, rawSecp256k1PubkeyToRawAddress(pubkey)), algo: "secp256k1", pubkey };
  });

  constructor(private readonly key: DerivedSigningKey | TransactionCheckingKey) {}

  async getAccounts(): Promise<readonly AccountData[]> {
    return [await this.#getAccount()];
  }

  async getFirstAddress(): Promise<string> {
    return (await this.#getAccount()).address;
  }

  async signDirect(signerAddress: string, signDoc: Parameters<OfflineDirectSigner["signDirect"]>[1]): Promise<DirectSignResponse> {
    const { key } = this;
    const { chainId, bodyBytes, authInfoBytes } = signDoc;
    const askForSignature =
      "signTransaction" in key
        ? () => key.signTransaction({ chainId, accountNumber: signDoc.accountNumber.toString(), bodyBytes, authInfoBytes })
        : (digest: Uint8Array) => key.signSha256Digest(digest);

    return { signed: signDoc, signature: await this.#sign(signerAddress, makeSignBytes(signDoc), askForSignature) };
  }

  async signAmino(signerAddress: string, signDoc: StdSignDoc): Promise<AminoSignResponse> {
    const { key } = this;

    if (!("signSha256Digest" in key)) {
      throw new Error("The key service signs transactions it has checked and takes no digest, so this wallet signs no amino document");
    }

    return { signed: signDoc, signature: await this.#sign(signerAddress, serializeSignDoc(signDoc), digest => key.signSha256Digest(digest)) };
  }

  async #sign(signerAddress: string, signBytes: Uint8Array, askForSignature: (digest: Uint8Array) => Promise<Uint8Array>): Promise<StdSignature> {
    const account = await this.#getAccount();

    if (signerAddress !== account.address) {
      throw new Error(`Address ${signerAddress} not found in wallet`);
    }

    const digest = sha256(signBytes);
    const signature = await askForSignature(digest);

    if (!(await Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(signature), digest, account.pubkey))) {
      throw new Error("The key service returned a signature that does not verify against this wallet's public key");
    }

    return encodeSecp256k1Signature(account.pubkey, signature);
  }
}
