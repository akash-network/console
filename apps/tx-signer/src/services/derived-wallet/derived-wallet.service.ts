import type { OfflineAminoSigner } from "@cosmjs/amino";
import { inject, singleton } from "tsyringe";

import { memoizeAsync } from "@src/caching/helpers/helpers";
import { KeyServiceWallet } from "@src/lib/key-service-wallet/key-service-wallet";
import type { SigningWallet } from "@src/lib/wallet/wallet";
import { AppConfigService } from "@src/services/app-config/app-config.service";
import { DerivationSeedService } from "@src/services/derivation-seed/derivation-seed.service";
import { DerivedKeyClientService } from "@src/services/derived-key-client/derived-key-client.service";

/** Signs transactions and, as amino, the provider tokens issued in a user wallet's name. */
export type DerivedWallet = SigningWallet & OfflineAminoSigner;

const MAX_REMEMBERED_PUBLIC_KEYS = 10_000;

/** Gives the wallet of a user, whose key is with the key service when the signer is pointed at one and derived here otherwise. */
@singleton()
export class DerivedWalletService {
  readonly #getPublicKeyFromKeyService = memoizeAsync(
    (derivationIndex: number, seedVersion: string) => this.derivedKeyClient.getCompressedPublicKey({ derivationIndex, seedVersion }),
    { maxEntries: MAX_REMEMBERED_PUBLIC_KEYS }
  );

  constructor(
    @inject(AppConfigService) private readonly config: AppConfigService,
    @inject(DerivationSeedService) private readonly derivationSeedService: DerivationSeedService,
    @inject(DerivedKeyClientService) private readonly derivedKeyClient: DerivedKeyClientService
  ) {}

  getWallet(derivationIndex: number, seedVersion: string): DerivedWallet {
    if (!this.config.get("DERIVED_KEY_SERVICE_URL")) return this.derivationSeedService.deriveWallet(derivationIndex, seedVersion);

    const key = { derivationIndex, seedVersion };
    const getCompressedPublicKey = () => this.#getPublicKeyFromKeyService(derivationIndex, seedVersion);

    if (this.config.get("DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS")) {
      return new KeyServiceWallet({ getCompressedPublicKey, signTransaction: transaction => this.derivedKeyClient.signTransaction(key, transaction) });
    }

    return new KeyServiceWallet({ getCompressedPublicKey, signSha256Digest: digest => this.derivedKeyClient.signSha256Digest(key, digest) });
  }
}
