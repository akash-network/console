const PERMISSIONS = [
  { key: "dns", type: "edit" },
  { key: "zone", type: "read" }
];

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,255}$/;

export const CLOUDFLARE_TOKENS_URL = "https://dash.cloudflare.com/profile/api-tokens";

/** Cloudflare's form with only the permissions Console needs filled in; its owner still narrows the domains there. */
export const NEW_CLOUDFLARE_TOKEN_URL = `${CLOUDFLARE_TOKENS_URL}?${new URLSearchParams({
  permissionGroupKeys: JSON.stringify(PERMISSIONS),
  accountId: "*",
  zoneId: "all",
  name: "Akash Console failover"
})}`;

export function isCloudflareToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}
