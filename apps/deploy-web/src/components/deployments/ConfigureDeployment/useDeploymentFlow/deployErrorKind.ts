import { extractApiErrorCode, isApiError } from "@akashnetwork/openapi-sdk";

/** Analytics group deploy failures by these values, so they stay few and keep their names. */
export type DeployErrorKind = "timeout" | "insufficient_funds" | "provider_unreachable" | "chain_error" | "unknown";

const HTTP_BAD_REQUEST = 400;

const HTTP_PAYMENT_REQUIRED = 402;

const MANIFEST_NOT_DELIVERED = "manifest_not_delivered";

const PROVIDER_ERROR_CODES = new Set<string | null>(["provider_unreachable", MANIFEST_NOT_DELIVERED]);

/** The api sends these only once it has ruled out the lease landing. */
const NO_LEASE_ERROR_CODES = new Set<string | null>(["provider_unreachable", "tx_not_included"]);

const TX_OUTCOME_UNKNOWN = "tx_outcome_unknown";

const TIMEOUT_ERROR_CODES = new Set<string | null>([TX_OUTCOME_UNKNOWN, "tx_not_included"]);

/** A gateway that gave up on the api answers without the api's error code, and Console's own proxy does it with a 499. */
const TIMEOUT_STATUSES = new Set([408, 499, 504]);

export function deployErrorKindOf(cause: unknown): DeployErrorKind {
  if (!isApiError(cause)) return "unknown";

  const code = extractApiErrorCode(cause);
  if (PROVIDER_ERROR_CODES.has(code)) return "provider_unreachable";
  if (TIMEOUT_ERROR_CODES.has(code) || TIMEOUT_STATUSES.has(cause.status)) return "timeout";
  if (cause.status === HTTP_PAYMENT_REQUIRED) return "insufficient_funds";
  return "chain_error";
}

/** The api sends no manifest once it answers this, even when the lease lands later. */
export function isTxOutcomeUnknown(cause: unknown): boolean {
  return isApiError(cause) && extractApiErrorCode(cause) === TX_OUTCOME_UNKNOWN;
}

/** The api finishes a lease request whose connection was cut, so neither a cut nor an undecided transaction says that no lease lands. */
export function isLeaseOutcomeUnknown(cause: unknown): boolean {
  if (!isApiError(cause)) return false;

  return isTxOutcomeUnknown(cause) || (extractApiErrorCode(cause) === null && TIMEOUT_STATUSES.has(cause.status));
}

/** Another provider is safe to lease only once the api has ruled out this lease landing, or the two leases could both land. */
export function canLeaseElsewhere(cause: unknown): boolean {
  if (!isApiError(cause)) return false;

  const code = extractApiErrorCode(cause);
  if (NO_LEASE_ERROR_CODES.has(code)) return true;
  return cause.status === HTTP_BAD_REQUEST && code !== MANIFEST_NOT_DELIVERED;
}
