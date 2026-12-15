import { isApiError } from "@akashnetwork/openapi-sdk";

const QUOTA_REACHED_CODE = "template_quota_reached";

const QUOTA_REACHED_FALLBACK = "Your organization reached its limit on templates. Delete templates you no longer need to save new ones.";

/** The API words the limit and how to make room itself, so its message is shown as is. */
export function readTemplateQuota(error: unknown): string | undefined {
  if (!isApiError(error)) return undefined;

  const body: { code?: unknown; message?: unknown } = error.body && typeof error.body === "object" ? error.body : {};
  if (body.code !== QUOTA_REACHED_CODE) return undefined;

  return typeof body.message === "string" && body.message ? body.message : QUOTA_REACHED_FALLBACK;
}
