import { fromBase64 } from "@cosmjs/encoding";
import type { GeneratedType } from "@cosmjs/proto-signing";
import { TextProposal } from "cosmjs-types/cosmos/gov/v1beta1/gov";
import { MsgExecuteContract, MsgInstantiateContract, MsgMigrateContract } from "cosmjs-types/cosmwasm/wasm/v1/tx";
import { MsgRecoverClient } from "cosmjs-types/ibc/core/client/v1/tx";

import { toCanonicalJson } from "@src/pipeline/canonical-json";
import type { Registry } from "@src/providers/type-registry.provider";

export const LEGACY_CONTENT_TYPE_URL = "/cosmos.gov.v1.MsgExecLegacyContent";

/** A code upload proposal carries a whole wasm binary, which no reader shows. */
export const MAX_CONTENT_BYTES = 256 * 1024;

/** Types the block decoder leaves undecoded, because in transactions their bodies are too bulky or of no use to a reader. */
const TYPES_DECODED_ONLY_IN_PROPOSALS: ReadonlyMap<string, GeneratedType> = new Map<string, GeneratedType>([
  ["/ibc.core.client.v1.MsgRecoverClient", MsgRecoverClient],
  ["/cosmwasm.wasm.v1.MsgExecuteContract", MsgExecuteContract],
  ["/cosmwasm.wasm.v1.MsgInstantiateContract", MsgInstantiateContract],
  ["/cosmwasm.wasm.v1.MsgMigrateContract", MsgMigrateContract]
]);

const LEGACY_CONTENT_TYPE_PATTERN = /Proposal$/;

export interface ProposalMessage {
  type: string;
  /** Null when the message cannot be read, or is too large to be worth serving. */
  content: Record<string, unknown> | null;
}

export interface ProposalContent {
  title: string | null;
  summary: string | null;
  messages: ProposalMessage[];
}

export interface EncodedMessage {
  typeUrl: string;
  value?: unknown;
}

/** Reads the messages of a proposal as the gov handler stored them: a list of encoded messages, or the single encoded content of a v1beta1 proposal, which holds its title and description too. */
export function readProposalContent(stored: unknown, registry: Registry): ProposalContent {
  const encoded = (Array.isArray(stored) ? stored : [stored]).filter(isEncodedMessage);
  const messages = encoded.map(message => readMessage(message, registry));
  const described = messages.find(({ content }) => typeof content?.title === "string")?.content;

  return {
    title: textOrNull(described?.title),
    summary: textOrNull(described?.description),
    messages
  };
}

function readMessage({ typeUrl, value }: EncodedMessage, registry: Registry): ProposalMessage {
  const content = decodeContent(typeUrl, value, registry);
  const legacyContent = typeUrl === LEGACY_CONTENT_TYPE_URL ? content?.content : undefined;

  return isEncodedMessage(legacyContent) ? readMessage(legacyContent, registry) : { type: typeUrl, content };
}

function decodeContent(typeUrl: string, value: unknown, registry: Registry): Record<string, unknown> | null {
  if (typeof value !== "string") return null;

  try {
    return toCanonicalJson(findType(typeUrl, registry)?.decode(fromBase64(value)), MAX_CONTENT_BYTES) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

/** Every v1beta1 content starts with the title and description of a text proposal, so one of a retired type can still be read as that. */
function findType(typeUrl: string, registry: Registry): GeneratedType | undefined {
  const type = registry.lookupType(typeUrl) ?? TYPES_DECODED_ONLY_IN_PROPOSALS.get(typeUrl);

  return type ?? (LEGACY_CONTENT_TYPE_PATTERN.test(typeUrl) ? TextProposal : undefined);
}

function isEncodedMessage(value: unknown): value is EncodedMessage {
  return typeof value === "object" && value !== null && "typeUrl" in value && typeof value.typeUrl === "string";
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
