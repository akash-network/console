import { storeInvitationToken } from "@src/lib/organization-invitation/invitation-token-storage";

const INVITATIONS_PATHNAME = "/invitations";

type LinkToken = { pathname: string; token: string };

let hiddenLinkToken: LinkToken | undefined;

/** Must run before the router and any analytics start, since they record the address a page opened with. */
export function keepLinkTokensOutOfAddress(): void {
  hideLinkToken();
  window.addEventListener("popstate", hideLinkToken);
  window.addEventListener("hashchange", hideLinkToken);
}

/** Hands over the token of the link that opened the current page, once. */
export function takeLinkToken(): string | null {
  hideLinkToken();
  if (hiddenLinkToken?.pathname !== window.location.pathname) return null;

  const { token } = hiddenLinkToken;
  hiddenLinkToken = undefined;
  return token;
}

function hideLinkToken(): void {
  const { hash, pathname, search } = window.location;
  const token = new URLSearchParams(hash.slice(1)).get("token");
  if (!token) return;

  hiddenLinkToken = { pathname, token };
  if (pathname === INVITATIONS_PATHNAME) storeInvitationToken(token);
  window.history.replaceState(window.history.state, "", `${pathname}${search}`);
}
