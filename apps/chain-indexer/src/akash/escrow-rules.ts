import type { EscrowRules } from "@src/akash/settlement";
import type { EnvConfig } from "@src/config/env.config";

/** Each network's akash-node v1.1.0 upgrade height; a testnet launches on a later release, so the rule holds from its first block. */
const WHOLE_UNIT_SETTLEMENT_HEIGHTS: Record<EnvConfig["NETWORK"], number> = {
  mainnet: 24_332_547,
  sandbox: 747_200,
  testnet: 1
};

export function escrowRulesOf(network: EnvConfig["NETWORK"]): EscrowRules {
  return { wholeUnitSettlementHeight: WHOLE_UNIT_SETTLEMENT_HEIGHTS[network] };
}
