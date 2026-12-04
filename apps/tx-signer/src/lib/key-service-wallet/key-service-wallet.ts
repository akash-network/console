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

/** Signs for a user wallet whose key is held by the key service, so this process holds no seed to derive it from. */
export class KeyServiceWallet implements OfflineDirectSigner, OfflineAminoSigner {
  readonly #getAccount = memoizeAsync(async (): Promise<AccountData> => {
    const pubkey = await this.key.getCompressedPublicKey();

    return { address: toBech32(WALLET_ADDRESS_PREFIX, rawSecp256k1PubkeyToRawAddress(pubkey)), algo: "secp256k1", pubkey };
  });

  constructor(private readonly key: DerivedSigningKey) {}

  async getAccounts(): Promise<readonly AccountData[]> {
    return [await this.#getAccount()];
  }

  async getFirstAddress(): Promise<string> {
    return (await this.#getAccount()).address;
  }

  async signDirect(signerAddress: string, signDoc: Parameters<OfflineDirectSigner["signDirect"]>[1]): Promise<DirectSignResponse> {
    return { signed: signDoc, signature: await this.#sign(signerAddress, makeSignBytes(signDoc)) };
  }

  async signAmino(signerAddress: string, signDoc: StdSignDoc): Promise<AminoSignResponse> {
    return { signed: signDoc, signature: await this.#sign(signerAddress, serializeSignDoc(signDoc)) };
  }

  async #sign(signerAddress: string, signBytes: Uint8Array): Promise<StdSignature> {
    const account = await this.#getAccount();

    if (signerAddress !== account.address) {
      throw new Error(`Address ${signerAddress} not found in wallet`);
    }

    const digest = sha256(signBytes);
    const signature = await this.key.signSha256Digest(digest);

    if (!(await Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(signature), digest, account.pubkey))) {
      throw new Error("The key service returned a signature that does not verify against this wallet's public key");
    }

    return encodeSecp256k1Signature(account.pubkey, signature);
  }
}
