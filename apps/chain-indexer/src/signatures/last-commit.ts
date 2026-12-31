import { fromBech32, toHex } from "@cosmjs/encoding";

import { decodeIfBase64 } from "@src/pipeline/decode-if-base64";
import type { RpcBlockResult, RpcCommitSignature, RpcEvent } from "@src/rpc/rpc-types";

/** The precommits a block carries for the block before it, by consensus (hex) address. */
export interface DecodedLastCommit {
  height: number;
  signed: string[];
  nil: string[];
  missed: string[];
  /** Absent precommits no liveness event names, which the slashing module skips for a jailed validator. */
  unidentifiedMissedCount: number;
}

const BLOCK_ID_FLAG_ABSENT = 1;
const BLOCK_ID_FLAG_COMMIT = 2;
const BLOCK_ID_FLAG_NIL = 3;

const LIVENESS_EVENT_TYPE = "liveness";
const LIVENESS_ADDRESS_ATTRIBUTE = "address";

/** An absent precommit carries no address, so the validators that missed are named by the liveness events the slashing module emits for them in the same block. */
export function parseLastCommit(block: RpcBlockResult, blockEvents: RpcEvent[]): DecodedLastCommit | null {
  const commit = block.block.last_commit;
  if (!commit || commit.signatures.length === 0) {
    return null;
  }

  const signed = addressesWithFlag(commit.signatures, BLOCK_ID_FLAG_COMMIT);
  const nil = addressesWithFlag(commit.signatures, BLOCK_ID_FLAG_NIL);
  const voted = new Set([...signed, ...nil]);
  const missed = [...new Set(livenessAddresses(blockEvents))].filter(address => !voted.has(address));
  const absentCount = commit.signatures.filter(signature => signature.block_id_flag === BLOCK_ID_FLAG_ABSENT).length;

  return { height: Number(commit.height), signed, nil, missed, unidentifiedMissedCount: Math.max(absentCount - missed.length, 0) };
}

function addressesWithFlag(signatures: RpcCommitSignature[], flag: number): string[] {
  return signatures
    .filter(signature => signature.block_id_flag === flag && signature.validator_address)
    .map(signature => signature.validator_address.toUpperCase());
}

function livenessAddresses(blockEvents: RpcEvent[]): string[] {
  return blockEvents
    .filter(event => event.type === LIVENESS_EVENT_TYPE)
    .flatMap(event => event.attributes.filter(attribute => decodeIfBase64(attribute.key) === LIVENESS_ADDRESS_ATTRIBUTE))
    .flatMap(attribute => consensusHexAddress(decodeIfBase64(attribute.value ?? "")) ?? []);
}

function consensusHexAddress(bech32Address: string): string | null {
  try {
    return toHex(fromBech32(bech32Address).data).toUpperCase();
  } catch {
    return null;
  }
}
