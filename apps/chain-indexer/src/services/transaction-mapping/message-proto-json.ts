import type { Registry } from "@src/providers/type-registry.provider";

interface ProtoJsonCodec {
  fromJSON(json: unknown): unknown;
  toJSON(message: unknown): unknown;
}

/**
 * Stored bodies are the decoded message as plain JSON (camelCase fields, enums as numbers), while explorers expect each type's own
 * proto JSON, which the chain SDK types read and write in snake_case; a body the installed types cannot rebuild is served as stored.
 */
export function toProtoJson(registry: Registry, typeUrl: string, body: unknown): unknown {
  const codec = registry.lookupType(typeUrl);
  if (body === null || body === undefined || !isProtoJsonCodec(codec)) {
    return body ?? null;
  }
  try {
    return codec.toJSON(codec.fromJSON(withSnakeCaseAliases(body)));
  } catch {
    return body;
  }
}

function isProtoJsonCodec(codec: unknown): codec is ProtoJsonCodec {
  return typeof codec === "object" && codec !== null && "fromJSON" in codec && "toJSON" in codec;
}

/** Generated types disagree on which spelling `fromJSON` reads, so every field is offered under both. */
function withSnakeCaseAliases(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withSnakeCaseAliases);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const aliased: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const converted = withSnakeCaseAliases(entry);
    aliased[key] = converted;
    aliased[key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)] = converted;
  }
  return aliased;
}
