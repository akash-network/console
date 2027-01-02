import { hasUrlTokens } from "@src/utils/redactUrlTokens/redactUrlTokens";

const CALLBACK_PATHNAME = "/organization/cloudflare/callback";

/** Also matches the callback inside a URL that is itself a parameter, encoded once or more. */
const CALLBACK_URL = /cloudflare(?:\/|%(?:25)*2F)callback/i;

export type CloudflareReturn = { code: string | null; state: string | null; isDeclined: boolean };

let keptReturn: CloudflareReturn | undefined;

/** Must run before the router and any analytics start, since they record the address a page opened with. */
export function keepCloudflareReturnOutOfAddress(): void {
  const { pathname, search } = window.location;
  if (pathname !== CALLBACK_PATHNAME || !search) return;

  const params = new URLSearchParams(search);
  keptReturn = { code: params.get("code"), state: params.get("state"), isDeclined: params.get("error") === "access_denied" };
  window.history.replaceState(window.history.state, "", pathname);
}

export function readCloudflareReturn(): CloudflareReturn | undefined {
  keepCloudflareReturnOutOfAddress();
  return keptReturn;
}

/** Cloudflare may withdraw the access it just gave when a code comes back twice, so a page mounted again must not find it. */
export function forgetCloudflareReturn(): void {
  keptReturn = undefined;
}

export function carriesCloudflareReturn(url: string): boolean {
  return CALLBACK_URL.test(url) && hasUrlTokens(url);
}
