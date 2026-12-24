import { fromHex, toBech32 } from "@cosmjs/encoding";

import type { Validators } from "@src/db/schema";
import type { Validator } from "@src/http-schemas/validators.schema";

const CONSENSUS_ADDRESS_PREFIX = "akashvalcons";
const CONSENSUS_HEX_PATTERN = /^[0-9A-Fa-f]{40}$/;

export type ValidatorRow = typeof Validators.$inferSelect;

export function toValidator(row: ValidatorRow, bondedTokens: number): Omit<Validator, "uptime" | "votingRecord"> {
  return {
    operatorAddress: row.operatorAddress,
    accountAddress: row.accountAddress,
    consensusAddress: toConsensusAddress(row.hexAddress),
    hexAddress: row.hexAddress,
    moniker: row.moniker,
    identity: row.identity,
    website: row.website,
    avatarUrl: row.keybaseAvatarUrl,
    status: row.status,
    jailed: row.jailed,
    tokens: row.tokens,
    votingPowerShare: votingPowerShareOf(row, bondedTokens),
    delegatorShares: row.delegatorShares,
    commission: { rate: row.commissionRate, maxRate: row.commissionMaxRate, maxChangeRate: row.commissionMaxChangeRate }
  };
}

function toConsensusAddress(hexAddress: string | null): string | null {
  return hexAddress !== null && CONSENSUS_HEX_PATTERN.test(hexAddress) ? toBech32(CONSENSUS_ADDRESS_PREFIX, fromHex(hexAddress)) : null;
}

function votingPowerShareOf(row: ValidatorRow, bondedTokens: number): number | null {
  if (row.status !== "bonded" || row.tokens === null || bondedTokens <= 0) {
    return null;
  }
  return Number(row.tokens) / bondedTokens;
}
