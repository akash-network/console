const TOKEN_PARAMETER = /(^|[#&?;])((?:token|code|state)=)[^&#;\s]*/gi;

/** Matches the same parameters inside a URL that is itself a parameter, encoded once or more, up to the next delimiter encoded as often. */
const NESTED_TOKEN_PARAMETER = /((?:[#&?;]|%(?:25)*(?:23|26|3B|3F))(?:token|code|state)%((?:25)*)3D)(?:(?!%\2(?:23|26|3B))[^&#;\s])*/gi;

export const REDACTED = "[redacted]";

export function redactUrlTokens(url: string): string {
  return url.replace(TOKEN_PARAMETER, `$1$2${REDACTED}`).replace(NESTED_TOKEN_PARAMETER, `$1${REDACTED}`);
}

export function hasUrlTokens(url: string): boolean {
  return redactUrlTokens(url) !== url;
}
