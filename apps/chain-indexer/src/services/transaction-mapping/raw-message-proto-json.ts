import * as contractMessages from "cosmjs-types/cosmwasm/wasm/v1/tx";

import type { Registry } from "@src/providers/type-registry.provider";

export interface RawMessage {
  typeUrl: string;
  value: Uint8Array;
}

interface RawMessageCodec {
  decode(bytes: Uint8Array): unknown;
  toJSON(message: unknown): unknown;
}

/** Contract messages are left out of the block decoder's registry so their bodies are not stored, and are decoded here only when one is asked for. */
const CONTRACT_MESSAGE_CODECS: ReadonlyMap<string, RawMessageCodec> = new Map(
  Object.values(contractMessages).flatMap(codec => (isContractMessageCodec(codec) ? [[codec.typeUrl, codec] as const] : []))
);

/** The proto JSON of a message as the chain holds it, or null for a type nothing installed can decode. */
export function rawMessageToProtoJson(registry: Registry, message: RawMessage): unknown {
  const codec = registry.lookupType(message.typeUrl) ?? CONTRACT_MESSAGE_CODECS.get(message.typeUrl);
  if (!isRawMessageCodec(codec)) {
    return null;
  }
  try {
    return codec.toJSON(codec.decode(message.value));
  } catch {
    return null;
  }
}

function isRawMessageCodec(codec: unknown): codec is RawMessageCodec {
  return typeof codec === "object" && codec !== null && "decode" in codec && "toJSON" in codec;
}

function isContractMessageCodec(codec: unknown): codec is RawMessageCodec & { typeUrl: string } {
  return isRawMessageCodec(codec) && "typeUrl" in codec && typeof codec.typeUrl === "string";
}
