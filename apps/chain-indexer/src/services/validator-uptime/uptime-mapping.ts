import { fromBech32, toHex } from "@cosmjs/encoding";

import type { BlockSignatureStatus, RecentBlockSignature, UptimeCounts } from "@src/http-schemas/validator-uptime.schema";

export type ValidatorAddressLookup = { operatorAddress: string } | { hexAddress: string };

export interface StoredBlockSignatures {
  height: number;
  signedValidatorIds: number[];
  nilValidatorIds: number[];
  missedValidatorIds: number[];
}

export interface RecentBlocksInput {
  fromHeight: number;
  toHeight: number;
  size: number;
  validatorId: number | null;
  hexAddress: string;
  signatures: StoredBlockSignatures[];
  proposers: ReadonlyMap<number, string>;
}

const OPERATOR_ADDRESS_PREFIX = "akashvaloper1";
const CONSENSUS_ADDRESS_PREFIX = "akashvalcons1";

export function toValidatorAddressLookup(address: string): ValidatorAddressLookup {
  if (address.startsWith(OPERATOR_ADDRESS_PREFIX)) {
    return { operatorAddress: address };
  }
  if (address.startsWith(CONSENSUS_ADDRESS_PREFIX)) {
    return { hexAddress: toHex(fromBech32(address).data).toUpperCase() };
  }
  return { hexAddress: address.toUpperCase() };
}

export function toUptimeCounts(signed: number, missed: number): UptimeCounts {
  const counted = signed + missed;
  return { signed, missed, ratio: counted === 0 ? null : signed / counted };
}

export function signatureStatusOf(signatures: StoredBlockSignatures | undefined, validatorId: number | null): BlockSignatureStatus {
  if (!signatures || validatorId === null) {
    return "none";
  }
  if (signatures.signedValidatorIds.includes(validatorId)) {
    return "commit";
  }
  if (signatures.nilValidatorIds.includes(validatorId)) {
    return "nil";
  }
  return signatures.missedValidatorIds.includes(validatorId) ? "missed" : "none";
}

/** One entry per height from the newest down, so a height with no stored commit still shows as `none` rather than leaving a gap in the grid. */
export function buildRecentBlocks(input: RecentBlocksInput): RecentBlockSignature[] {
  const signaturesByHeight = new Map(input.signatures.map(row => [row.height, row]));
  const oldestHeight = Math.max(input.fromHeight, input.toHeight - input.size + 1);

  return Array.from({ length: input.toHeight - oldestHeight + 1 }, (_, offset) => {
    const height = input.toHeight - offset;
    return {
      height,
      signature: signatureStatusOf(signaturesByHeight.get(height), input.validatorId),
      proposed: input.proposers.get(height) === input.hexAddress
    };
  });
}
