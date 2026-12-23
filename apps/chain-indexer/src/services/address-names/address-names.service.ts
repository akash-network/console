import { inArray, isNotNull } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Validators } from "@src/db/schema";
import type { AddressName } from "@src/http-schemas/address-names.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { listIbcEscrowNames, listModuleNames } from "@src/services/address-names/derived-addresses";
import { PUBLISHED_ADDRESSES } from "@src/services/address-names/published-addresses";

const KNOWN_NAMES: AddressName[] = [
  ...listModuleNames().map(named => ({ ...named, kind: "module" as const, source: null })),
  ...listIbcEscrowNames().map(named => ({ ...named, kind: "ibc_escrow" as const, source: null })),
  ...PUBLISHED_ADDRESSES
];

/** Who is behind an address, where the chain or a public page says so. */
@singleton()
export class AddressNamesService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list(): Promise<AddressName[]> {
    const [seenAccounts, validators] = await Promise.all([
      this.#db
        .select({ address: Accounts.address })
        .from(Accounts)
        .where(
          inArray(
            Accounts.address,
            KNOWN_NAMES.map(({ address }) => address)
          )
        ),
      this.#db.select({ address: Validators.accountAddress, name: Validators.moniker }).from(Validators).where(isNotNull(Validators.moniker))
    ]);
    const seenAddresses = new Set(seenAccounts.map(({ address }) => address));

    return [
      ...KNOWN_NAMES.filter(({ address }) => seenAddresses.has(address)),
      ...validators.flatMap(({ address, name }) => (address && name ? [{ address, name, kind: "validator" as const, source: null }] : []))
    ];
  }
}
