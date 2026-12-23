/** The feature flag session cookie, which the API also reads to recognise a returning browser. */
export const BROWSER_ID_COOKIE_NAME = "unleash-session-id";

export function readBrowserId(cookies: Partial<Record<string, string>>): string | undefined {
  return cookies[BROWSER_ID_COOKIE_NAME];
}
