/** Keeps a top-up's idempotency key from ever colliding with another flow's; the full key is `topup_<userId>_<attemptKey>`. */
export const TOP_UP_IDEMPOTENCY_KEY_PREFIX = "topup_";

/** A team organization's top-up gets its own namespace, `org_topup_<organizationId>_<userId>_<attemptKey>`, so no user key changes. */
export const TEAM_TOP_UP_IDEMPOTENCY_KEY_PREFIX = "org_topup_";

const TOP_UP_PREFIXES = [TOP_UP_IDEMPOTENCY_KEY_PREFIX, TEAM_TOP_UP_IDEMPOTENCY_KEY_PREFIX];

/** The key the client sent with a top-up, null for a charge no client started, such as an automatic reload. */
export function topUpAttemptKeyOf(idempotencyKey: string | null): string | null {
  if (!idempotencyKey || !TOP_UP_PREFIXES.some(prefix => idempotencyKey.startsWith(prefix))) return null;
  return idempotencyKey.slice(idempotencyKey.lastIndexOf("_") + 1);
}
