const NUL_CHARACTER = "\u0000";

/** Postgres rejects U+0000 in both text and jsonb, and chain strings may carry it, so every chain-supplied string is cleaned before it is stored. */
export function stripNulCharacters(value: string): string {
  return value.includes(NUL_CHARACTER) ? value.replaceAll(NUL_CHARACTER, "") : value;
}

/** Cleans every string and object key of a JSON-compatible tree, since proto map fields turn chain-supplied strings into keys. */
export function stripNulCharactersDeep(value: unknown): unknown {
  if (typeof value === "string") {
    return stripNulCharacters(value);
  }
  if (Array.isArray(value)) {
    return value.map(stripNulCharactersDeep);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [stripNulCharacters(key), stripNulCharactersDeep(entry)]));
  }
  return value;
}
