import type { Context, Next } from "hono";
import { container } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";

export interface CacheConfig {
  maxAge: number;
  staleWhileRevalidate?: number;
  immutable?: boolean;
}

export type CacheControlOptions = Partial<CacheConfig>;

/** A year is the longest max-age caches are expected to honour. */
export const IMMUTABLE_CACHE: CacheConfig = { maxAge: 31_536_000, immutable: true };

export const NO_STORE_CACHE: CacheConfig = { maxAge: 0 };

/**
 * Cache control middleware that sets Cache-Control headers based on route config.
 * - Preserves existing Cache-Control headers if already set
 * - Uses "private" for authenticated requests to prevent caching user-specific data publicly
 * - Uses "public" only for unauthenticated requests with cache config
 * - Defaults to "private, no-store" for routes without cache config
 */
export const cacheControlMiddleware = (options?: CacheControlOptions) => async (c: Context, next: Next) => {
  await next();

  if (c.req.method !== "GET" || c.res.status !== 200) return;

  const existingCacheControl = c.res.headers.get("Cache-Control");
  if (existingCacheControl) {
    return;
  }

  setCacheControl(c, options);
};

/** For a handler whose policy depends on what it found; the route's middleware keeps a header set here instead of its own. */
export function setCacheControl(c: Context, options?: CacheControlOptions): void {
  const authenticated = container.resolve(AuthService).safeCurrentUser?.userId;
  const cacheScope = authenticated ? "private" : "public";

  if (options?.maxAge) {
    const directives = [
      cacheScope,
      `max-age=${options.maxAge}`,
      options.staleWhileRevalidate ? `stale-while-revalidate=${options.staleWhileRevalidate}` : null,
      options.immutable ? "immutable" : null
    ].filter(Boolean);

    c.header("Cache-Control", directives.join(", "));
  } else {
    c.header("Cache-Control", `${cacheScope}, no-store`);
  }
}
