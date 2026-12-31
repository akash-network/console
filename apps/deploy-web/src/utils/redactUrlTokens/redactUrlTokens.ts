const TOKEN_PARAMETER = /(^|[#&?;])((?:token|code|state)=)[^&#;\s]*/gi;

const REDACTED = "[redacted]";

export function redactUrlTokens(url: string): string {
  return url.replace(TOKEN_PARAMETER, `$1$2${REDACTED}`);
}
