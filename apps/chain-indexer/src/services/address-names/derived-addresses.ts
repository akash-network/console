import { toBech32 } from "@cosmjs/encoding";
import { createHash } from "node:crypto";

import { AKASH_ADDRESS_PREFIX } from "@src/genesis/genesis-address";
import { deriveModuleAddress } from "@src/pipeline/balance/module-address-registry";

const MAX_IBC_CHANNEL = 999;
const ICS20_VERSION = "ics20-1";

/** Named for what the account holds, since the chain's own module names mean little to most readers. */
const NAMES_BY_MODULE: Record<string, string> = {
  bonded_tokens_pool: "Staked AKT pool",
  not_bonded_tokens_pool: "Unbonding AKT pool",
  distribution: "Community pool and staking rewards",
  fee_collector: "Transaction fee collector",
  mint: "Mint module",
  gov: "Proposal deposits",
  escrow: "Deployment escrow",
  hold: "Hold module",
  sink: "AKT migration to Solana",
  bme: "Burn-mint equilibrium vault",
  transfer: "IBC transfer module"
};

export interface NamedAddress {
  address: string;
  name: string;
}

export function listModuleNames(): NamedAddress[] {
  return Object.entries(NAMES_BY_MODULE).map(([moduleName, name]) => ({ address: deriveModuleAddress(moduleName, AKASH_ADDRESS_PREFIX), name }));
}

export function listIbcEscrowNames(): NamedAddress[] {
  return Array.from({ length: MAX_IBC_CHANNEL + 1 }, (_, channel) => ({
    address: deriveIbcEscrowAddress(`channel-${channel}`),
    name: `IBC escrow, channel-${channel}`
  }));
}

/** The account that keeps the tokens sent out over a channel, derived as ibc-go's `GetEscrowAddress` does. */
export function deriveIbcEscrowAddress(channelId: string): string {
  const digest = createHash("sha256").update(`${ICS20_VERSION}\0transfer/${channelId}`).digest();
  return toBech32(AKASH_ADDRESS_PREFIX, digest.subarray(0, 20));
}
