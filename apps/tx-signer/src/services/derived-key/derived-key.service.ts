import { Secp256k1 } from "@cosmjs/crypto";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { ADDRESS_ONLY_SEED_VERSIONS } from "@src/lib/seed-version/seed-version";
import { DerivationSeedService } from "@src/services/derivation-seed/derivation-seed.service";

export type DerivedKeyRef = { derivationIndex: number; seedVersion: string };

const SCALAR_BYTES = 32;

/** Signs with the key of a user wallet for a caller that never sees the seed it is derived from. */
@singleton()
export class DerivedKeyService {
  constructor(@inject(DerivationSeedService) private readonly derivationSeedService: DerivationSeedService) {}

  async getCompressedPublicKey({ derivationIndex, seedVersion }: DerivedKeyRef): Promise<Uint8Array> {
    const { pubkey } = await this.derivationSeedService.deriveKeypair(derivationIndex, seedVersion);

    return Secp256k1.compressPubkey(pubkey);
  }

  /** Resolves to `r` then `s`, 32 bytes each, the form a transaction carries. */
  async signSha256Digest({ derivationIndex, seedVersion }: DerivedKeyRef, digest: Uint8Array): Promise<Uint8Array> {
    if (ADDRESS_ONLY_SEED_VERSIONS.has(seedVersion)) {
      throw createError(403, `Derivation seed ${seedVersion} only answers addresses, so nothing is signed with it`);
    }

    const { privkey } = await this.derivationSeedService.deriveKeypair(derivationIndex, seedVersion);
    const signature = await Secp256k1.createSignature(digest, privkey);

    return Uint8Array.from([...signature.r(SCALAR_BYTES), ...signature.s(SCALAR_BYTES)]);
  }
}
