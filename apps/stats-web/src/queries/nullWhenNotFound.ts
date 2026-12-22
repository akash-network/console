import { isApiError } from "@akashnetwork/openapi-sdk";

const MISSING_STATUSES = [400, 404];

/** Answers null for something that does not exist or whose id is malformed, which no retry would change. */
export async function nullWhenNotFound<T>(request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (error) {
    if (isApiError(error) && MISSING_STATUSES.includes(error.status)) return null;
    throw error;
  }
}
