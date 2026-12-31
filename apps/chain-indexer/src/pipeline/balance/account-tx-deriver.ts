import type { AccountTxRole } from "@src/pipeline/balance/account-tx-roles";
import { roleBit } from "@src/pipeline/balance/account-tx-roles";
import { UNTRACKED_ACCOUNT_ADDRESSES } from "@src/pipeline/balance/module-address-registry";
import type { DecodedBlock } from "@src/pipeline/decoded-block";

/** One address's participation in a transaction, before its address is interned to an account id; `roles` is a bit set of {@link AccountTxRole}. */
export interface DerivedAccountTx {
  address: string;
  height: number;
  txIndex: number;
  roles: number;
}

/**
 * Builds the address activity log for a block: every transaction's signers plus the sender and recipient
 * of each of its `transfer` events, one row per `(address, txIndex)` with every role it played folded into
 * `roles`. Block-level events have no owning transaction and are skipped, and so are untracked system accounts.
 */
export function deriveAccountTxs(block: DecodedBlock): DerivedAccountTx[] {
  const rows = new Map<string, DerivedAccountTx>();

  const add = (address: string, txIndex: number, role: AccountTxRole) => {
    if (!address || UNTRACKED_ACCOUNT_ADDRESSES.has(address)) {
      return;
    }
    const key = `${address}|${txIndex}`;
    const existing = rows.get(key);
    if (existing) {
      existing.roles |= roleBit(role);
    } else {
      rows.set(key, { address, height: block.height, txIndex, roles: roleBit(role) });
    }
  };

  for (const tx of block.transactions) {
    for (const signer of tx.signerAddresses) {
      add(signer, tx.index, "signer");
    }

    for (const event of tx.events) {
      if (event.type === "transfer") {
        add(event.attributes.sender, tx.index, "sender");
        add(event.attributes.recipient, tx.index, "receiver");
      }
    }
  }

  return [...rows.values()];
}
