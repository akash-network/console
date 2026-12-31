import { createHmac } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";

import { userAgentMaxLength } from "@src/user/model-schemas/user/user.schema";
import type { UserOutput } from "@src/user/repositories";
import { normalizeEmailAddress } from "@src/workload-abuse/lib/email-domain/email-domain";

export interface AccountHashes {
  identityHash: string | null;
  emailHash: string | null;
}

const IDENTITY_HASH_PURPOSE = "deleted-account-identity";
const EMAIL_HASH_PURPOSE = "deleted-account-email";
const FINGERPRINT_HASH_PURPOSE = "deleted-account-fingerprint";
const BROWSER_HASH_PURPOSE = "refused-signup-browser";
const BROWSER_ID_HASH_PURPOSE = "deleted-account-browser-id";
const IPV4_MAPPED_IPV6_PREFIX = "::ffff:";

export interface Browser {
  ip: string | null | undefined;
  userAgent: string | null | undefined;
}

/** A stored hash only matches while the secret and its purpose stay as they were when it was written. */
export function hashAccount(secret: string, account: Pick<UserOutput, "userId" | "email">): AccountHashes {
  const email = normalizeEmailAddress(account.email);

  return {
    identityHash: account.userId ? keyedHash(secret, IDENTITY_HASH_PURPOSE, account.userId) : null,
    emailHash: email ? keyedHash(secret, EMAIL_HASH_PURPOSE, email) : null
  };
}

export function hashFingerprint(secret: string, fingerprint: UserOutput["lastFingerprint"]): string | null {
  return fingerprint ? keyedHash(secret, FINGERPRINT_HASH_PURPOSE, fingerprint) : null;
}

export function hashBrowserId(secret: string, browserId: UserOutput["lastBrowserId"]): string | null {
  return browserId ? keyedHash(secret, BROWSER_ID_HASH_PURPOSE, browserId) : null;
}

/** The user agent is cut to the length an account stores it at, so a refused request and the account created after it hash alike; null without an address and a user agent. */
export function hashBrowser(secret: string, { ip, userAgent }: Browser): string | null {
  const address = normalizeIpAddress(ip);
  if (!address || !userAgent) return null;

  return keyedHash(secret, BROWSER_HASH_PURPOSE, `${address} ${userAgent.slice(0, userAgentMaxLength)}`);
}

/** Auth0 reports the address a sign-up was refused at and Cloudflare the one its account is created from, and the two can spell one address differently. */
function normalizeIpAddress(ip: Browser["ip"]): string | null {
  if (!ip) return null;

  const address = ip.trim().toLowerCase();
  const ipv4 = address.startsWith(IPV4_MAPPED_IPV6_PREFIX) ? address.slice(IPV4_MAPPED_IPV6_PREFIX.length) : address;
  if (isIPv4(ipv4)) return ipv4;

  return isIPv6(address) ? address : null;
}

function keyedHash(secret: string, purpose: string, value: string): string {
  return createHmac("sha256", secret).update(`${purpose}:${value}`).digest("hex");
}
