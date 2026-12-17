import type { Registry } from "@src/providers/type-registry.provider";

interface ProtoJsonCodec {
  fromJSON(json: unknown): unknown;
  toJSON(message: unknown): unknown;
}

interface StoredDuration {
  seconds: string;
  nanos: number;
}

/** Generated types name an enum number they do not know with this placeholder, which would hide the value a newer chain version stored. */
const UNKNOWN_ENUM_NAME = "UNRECOGNIZED";

/**
 * Stored bodies are the decoded message as plain JSON (camelCase fields, enums as numbers), while explorers expect each type's own
 * proto JSON, which the chain SDK types read and write in snake_case; a body the installed types cannot rebuild in full is served as stored.
 */
export function toProtoJson(registry: Registry, typeUrl: string, body: unknown): unknown {
  const codec = registry.lookupType(typeUrl);
  if (body === null || body === undefined || !isProtoJsonCodec(codec)) {
    return body ?? null;
  }
  try {
    const protoJson = rebuildAsProtoJson(codec, withSnakeCaseAliases(body));
    return losesAnEnumValue(protoJson, body) ? body : protoJson;
  } catch {
    return body;
  }
}

/** A duration is stored as its decoded seconds and nanos, which the chain SDK's types stopped reading in favour of proto JSON's text form; other generated types still read only the stored form, so that one is tried first. */
function rebuildAsProtoJson(codec: ProtoJsonCodec, aliasedBody: unknown): unknown {
  try {
    return codec.toJSON(codec.fromJSON(aliasedBody));
  } catch {
    return codec.toJSON(codec.fromJSON(withDurationsAsText(aliasedBody)));
  }
}

function withDurationsAsText(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withDurationsAsText);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (isStoredDuration(value)) {
    return toDurationText(value);
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withDurationsAsText(entry)]));
}

function isStoredDuration(value: object): value is StoredDuration {
  return Object.keys(value).length === 2 && "seconds" in value && "nanos" in value && typeof value.seconds === "string" && typeof value.nanos === "number";
}

function toDurationText({ seconds, nanos }: StoredDuration): string {
  const sign = seconds.startsWith("-") || nanos < 0 ? "-" : "";
  const fraction = nanos === 0 ? "" : `.${String(Math.abs(nanos)).padStart(9, "0")}`;
  return `${sign}${seconds.replace("-", "")}${fraction}s`;
}

function losesAnEnumValue(protoJson: unknown, body: unknown): boolean {
  return holdsString(protoJson, UNKNOWN_ENUM_NAME) && !holdsString(body, UNKNOWN_ENUM_NAME);
}

function holdsString(value: unknown, wanted: string): boolean {
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some(entry => holdsString(entry, wanted));
  }
  return value === wanted;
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
