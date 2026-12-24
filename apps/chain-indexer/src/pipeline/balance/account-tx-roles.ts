export const ACCOUNT_TX_ROLES = ["receiver", "sender", "signer"] as const;

export type AccountTxRole = (typeof ACCOUNT_TX_ROLES)[number];

/** Bit positions are persisted in `account_txs.roles`; changing one rewrites the meaning of every stored row. */
const ROLE_BITS: Record<AccountTxRole, number> = { signer: 1, sender: 2, receiver: 4 };

export function roleBit(role: AccountTxRole): number {
  return ROLE_BITS[role];
}

export function decodeRoles(roles: number): AccountTxRole[] {
  return ACCOUNT_TX_ROLES.filter(role => (roles & ROLE_BITS[role]) !== 0);
}
