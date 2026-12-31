import { stripNulCharacters } from "@src/lib/strip-nul-characters";
import { decodeIfBase64 } from "@src/pipeline/decode-if-base64";
import type { RpcEvent } from "@src/rpc/rpc-types";

/** An ABCI event as a block explorer shows it: attributes in the chain's order, repeated keys kept, and `index` its position in the raw event list. */
export interface ExplorerEvent {
  index: number;
  type: string;
  msgIndex: number | null;
  attributes: [string, string][];
}

/**
 * Block-level events every block emits regardless of activity: per-validator distribution, the block reward, missed-signature
 * liveness, the mint and fee-distribution coin movements (already in the balance ledger) and the oracle's per-block aggregate.
 * They are ~95% of block event volume on mainnet and no explorer shows them.
 */
const RECURRING_BLOCK_EVENT_TYPES = new Set([
  "commission",
  "rewards",
  "proposer_reward",
  "liveness",
  "mint",
  "coin_spent",
  "coin_received",
  "transfer",
  "coinbase",
  "burn",
  "message",
  "akash.oracle.v1.EventAggregatedPrice",
  "akash.oracle.v2.EventAggregatedPrice"
]);

const MSG_INDEX_ATTRIBUTE = "msg_index";

/** IBC relayers post the counterparty's hex-encoded header on every client update; it repeats the MsgUpdateClient body and is ~90% of event bytes in the heaviest blocks. */
const ELIDED_ATTRIBUTES = new Set(["update_client/header"]);

export function toExplorerTxEvents(rawEvents: readonly RpcEvent[] | undefined): ExplorerEvent[] {
  return (rawEvents ?? []).map(toExplorerEvent);
}

export function toExplorerBlockEvents(rawEvents: readonly RpcEvent[]): ExplorerEvent[] {
  return rawEvents.map(toExplorerEvent).filter(event => !RECURRING_BLOCK_EVENT_TYPES.has(event.type));
}

function toExplorerEvent(event: RpcEvent, index: number): ExplorerEvent {
  const attributes = event.attributes.map(({ key, value }): [string, string] => {
    const decodedKey = stripNulCharacters(decodeIfBase64(key));
    const kept = value && !ELIDED_ATTRIBUTES.has(`${event.type}/${decodedKey}`);
    return [decodedKey, kept ? stripNulCharacters(decodeIfBase64(value)) : ""];
  });
  return { index, type: stripNulCharacters(event.type), msgIndex: readMsgIndex(attributes), attributes };
}

function readMsgIndex(attributes: [string, string][]): number | null {
  const raw = attributes.find(([key]) => key === MSG_INDEX_ATTRIBUTE)?.[1];
  const msgIndex = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isSafeInteger(msgIndex) ? msgIndex : null;
}
