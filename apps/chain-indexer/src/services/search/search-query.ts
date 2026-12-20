import { fromBech32, toHex } from "@cosmjs/encoding";

export type SearchTarget =
  | { kind: "height"; height: number }
  | { kind: "transactionHash"; hash: string }
  | { kind: "accountAddress"; address: string }
  | { kind: "operatorAddress"; address: string }
  | { kind: "consensusAddress"; hexAddress: string }
  | { kind: "monikerPrefix"; prefix: string };

const HEIGHT_PATTERN = /^\d{1,15}$/;
const TRANSACTION_HASH_PATTERN = /^[0-9a-fA-F]{64}$/;
const CONSENSUS_HEX_PATTERN = /^[0-9a-fA-F]{40}$/;
const ACCOUNT_PREFIX = "akash";
const OPERATOR_PREFIX = "akashvaloper";
const CONSENSUS_PREFIX = "akashvalcons";

/** What a search query can name: each shape maps to exactly one index-backed lookup, and anything unrecognised is read as the start of a moniker. */
export function classifySearchQuery(query: string): SearchTarget {
  if (HEIGHT_PATTERN.test(query)) {
    return { kind: "height", height: Number(query) };
  }
  if (TRANSACTION_HASH_PATTERN.test(query)) {
    return { kind: "transactionHash", hash: query.toUpperCase() };
  }
  if (CONSENSUS_HEX_PATTERN.test(query)) {
    return { kind: "consensusAddress", hexAddress: query.toUpperCase() };
  }
  return classifyBech32(query.toLowerCase()) ?? { kind: "monikerPrefix", prefix: query };
}

function classifyBech32(query: string): SearchTarget | null {
  const decoded = decodeBech32(query);
  switch (decoded?.prefix) {
    case ACCOUNT_PREFIX:
      return { kind: "accountAddress", address: query };
    case OPERATOR_PREFIX:
      return { kind: "operatorAddress", address: query };
    case CONSENSUS_PREFIX:
      return { kind: "consensusAddress", hexAddress: toHex(decoded.data).toUpperCase() };
    default:
      return null;
  }
}

function decodeBech32(query: string): ReturnType<typeof fromBech32> | null {
  try {
    return fromBech32(query);
  } catch {
    return null;
  }
}
