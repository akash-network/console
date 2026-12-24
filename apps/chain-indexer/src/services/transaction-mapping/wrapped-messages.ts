import { fromBase64 } from "@cosmjs/encoding";

import type { Registry } from "@src/providers/type-registry.provider";
import { rawMessageToProtoJson } from "@src/services/transaction-mapping/raw-message-proto-json";

/** Wrapping costs a sender only a few bytes per level, so a deep nest must not decide how much work a read does. */
const MAX_WRAPPED_DEPTH = 3;

/** Proto JSON keeps a message wrapped in another one as its type and bytes, so what those bytes say is added next to them as `decoded`. */
export function withDecodedWrappedMessages(registry: Registry, value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) {
    return value.map(entry => withDecodedWrappedMessages(registry, entry, depth));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }

  const wrapped = toWrappedMessage(value);
  if (wrapped) {
    const decoded = depth < MAX_WRAPPED_DEPTH ? rawMessageToProtoJson(registry, wrapped) : null;
    return { ...value, decoded: withDecodedWrappedMessages(registry, decoded, depth + 1) };
  }

  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withDecodedWrappedMessages(registry, entry, depth)]));
}

function toWrappedMessage(value: object) {
  const { type_url: snakeCaseTypeUrl, typeUrl = snakeCaseTypeUrl, value: bytes } = value as { type_url?: unknown; typeUrl?: unknown; value?: unknown };
  if (typeof typeUrl !== "string" || typeof bytes !== "string") return null;

  try {
    return { typeUrl, value: fromBase64(bytes) };
  } catch {
    return null;
  }
}
