import type { EscrowRules } from "@src/akash/settlement";
import type { EnvConfig } from "@src/config/env.config";

/** Each network's akash-node v1.0.0, v1.1.0 and v2.2.0 upgrade heights; a testnet launches on a later release, so every rule holds from its first block. */
const ESCROW_RULES: Record<EnvConfig["NETWORK"], EscrowRules> = {
  mainnet: { paymentOrderSettlementHeight: 23_939_793, wholeUnitSettlementHeight: 24_332_547, sameBlockPayoutHeight: 29_399_482, usdcForcedCloseHeight: 24_332_547 },
  sandbox: { paymentOrderSettlementHeight: 202_555, wholeUnitSettlementHeight: 747_200, sameBlockPayoutHeight: 6_081_150, usdcForcedCloseHeight: null },
  testnet: { paymentOrderSettlementHeight: 1, wholeUnitSettlementHeight: 1, sameBlockPayoutHeight: 1, usdcForcedCloseHeight: null }
};

export function escrowRulesOf(network: EnvConfig["NETWORK"]): EscrowRules {
  return ESCROW_RULES[network];
}
