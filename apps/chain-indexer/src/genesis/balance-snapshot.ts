import { z } from "zod";

import type { EnvConfig } from "@src/config/env.config";
import type { ParsedBalance } from "@src/genesis/genesis-schema";

/** The block in which each network's bank module began emitting `coin_spent` and `coin_received`; the ledger cannot follow balances up to it, so it takes the chain's balances after that block. */
const BALANCE_SNAPSHOT_HEIGHT: Record<EnvConfig["NETWORK"], number | null> = {
  mainnet: 5_629_650,
  sandbox: null,
  testnet: null
};

export function balanceSnapshotHeightOf(network: EnvConfig["NETWORK"]): number | null {
  return BALANCE_SNAPSHOT_HEIGHT[network];
}

export interface BalanceSnapshot {
  chainId: string;
  height: number;
  balances: ParsedBalance[];
}

const coinSchema = z.object({ denom: z.string().min(1), amount: z.string().regex(/^\d+$/) });

const snapshotSchema = z.object({
  chain_id: z.string().min(1),
  height: z.number().int().positive(),
  supply: z.array(coinSchema),
  balances: z.array(z.object({ address: z.string().min(1), coins: z.array(coinSchema) }))
});

/** A snapshot that misses an account leaves the ledger short for good, so its balances must add up to the total supply the chain reported at the same height. */
export function parseBalanceSnapshot(raw: unknown): BalanceSnapshot {
  const snapshot = snapshotSchema.parse(raw);
  const held = new Map<string, bigint>();
  for (const coin of snapshot.balances.flatMap(balance => balance.coins)) {
    held.set(coin.denom, (held.get(coin.denom) ?? 0n) + BigInt(coin.amount));
  }

  const supply = new Map(snapshot.supply.map(coin => [coin.denom, BigInt(coin.amount)]));
  for (const denom of new Set([...held.keys(), ...supply.keys()])) {
    const heldAmount = held.get(denom) ?? 0n;
    const supplyAmount = supply.get(denom) ?? 0n;
    if (heldAmount !== supplyAmount) {
      throw new Error(`Balance snapshot holds ${heldAmount} ${denom} but states a supply of ${supplyAmount}`);
    }
  }

  return { chainId: snapshot.chain_id, height: snapshot.height, balances: snapshot.balances };
}
