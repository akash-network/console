import { withSpan } from "@akashnetwork/instrumentation";
import { createOtelLogger } from "@akashnetwork/logging/otel";
import { context as otelContext, propagation, type Span, trace } from "@opentelemetry/api";
import { secondsInMinute } from "date-fns";
import { Context, Next } from "hono";
import { BadRequest, Unauthorized } from "http-errors";
import { LRUCache } from "lru-cache";
import { singleton } from "tsyringe";

import { AbilityService } from "@src/auth/services/ability/ability.service";
import { AuthService } from "@src/auth/services/auth.service";
import { RESERVATION_ID_HEADER, ReservationContextResolver } from "@src/billing/services/reservation-context/reservation-context.resolver";
import { cacheRegistry, nominalEntrySizing } from "@src/caching/cache-registry";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { AuthMethod } from "@src/core/types/app-context";
import type { HonoInterceptor } from "@src/core/types/hono-interceptor.type";
import {
  ORGANIZATION_ID_HEADER,
  OrganizationContextResolver,
  PROJECT_ID_HEADER
} from "@src/organization/services/organization-context/organization-context.resolver";
import { UserOutput, UserRepository } from "@src/user/repositories";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import { ApiKeyOutput, ApiKeyRepository } from "../repositories/api-key/api-key.repository";
import { ApiKeyAuthService } from "./api-key/api-key-auth.service";
import { UserAuthTokenService } from "./user-auth-token/user-auth-token.service";

const LAST_USER_ACTIVITY_THROTTLE_TIME_SECONDS = 30 * secondsInMinute;
const API_KEY_USE_THROTTLE_TIME_SECONDS = 30 * secondsInMinute;
const MAX_TRACKED_USERS = 1e5;
const MAX_TRACKED_API_KEYS = 1e5;
/** A `Date` under a user or API key id, so the registry ranks this cache far below the ones holding response payloads. */
const LAST_ACTIVITY_ENTRY_BYTES = 128;

const READ_ONLY_METHODS = ["GET", "HEAD"];

/** Registering runs on every web sign-in and is how a terminated user lands back on their own account. */
export const TERMINATED_ACCOUNT_ALLOWED_WRITES = [{ method: "POST", path: "/v1/register-user" }] as const;

/** A terminated account keeps a read-only web app and loses its API keys altogether. */
function isAllowedForTerminatedAccount(authMethod: AuthMethod, { method, path }: { method: string; path: string }): boolean {
  if (authMethod !== "bearer") return false;

  return READ_ONLY_METHODS.includes(method) || TERMINATED_ACCOUNT_ALLOWED_WRITES.some(allowed => allowed.method === method && allowed.path === path);
}

function authMethodOf(credentials: { bearer?: string; apiKey?: string }): AuthMethod {
  if (credentials.apiKey) return "api_key";
  if (credentials.bearer) return "bearer";
  return "none";
}

@singleton()
export class AuthInterceptor implements HonoInterceptor {
  private readonly logger = createOtelLogger({ context: AuthInterceptor.name });
  private readonly lastUserActivityCache = new LRUCache<string, Date>({
    max: MAX_TRACKED_USERS,
    ttl: LAST_USER_ACTIVITY_THROTTLE_TIME_SECONDS * 1000,
    allowStale: true,
    ...nominalEntrySizing(MAX_TRACKED_USERS, LAST_ACTIVITY_ENTRY_BYTES)
  });
  /** Kept per key, since a user active in a session or through another key says nothing about this one. */
  private readonly lastApiKeyUseCache = new LRUCache<string, Date>({
    max: MAX_TRACKED_API_KEYS,
    ttl: API_KEY_USE_THROTTLE_TIME_SECONDS * 1000,
    allowStale: true,
    ...nominalEntrySizing(MAX_TRACKED_API_KEYS, LAST_ACTIVITY_ENTRY_BYTES)
  });

  constructor(
    private readonly abilityService: AbilityService,
    private readonly userRepository: UserRepository,
    private readonly authService: AuthService,
    private readonly userAuthService: UserAuthTokenService,
    private readonly apiKeyRepository: ApiKeyRepository,
    private readonly apiKeyAuthService: ApiKeyAuthService,
    private readonly executionContextService: ExecutionContextService,
    private readonly organizationContextResolver: OrganizationContextResolver,
    private readonly accountStatusGuard: AccountStatusGuard,
    private readonly reservationContextResolver: ReservationContextResolver
  ) {
    cacheRegistry.register("AuthInterceptor#lastUserActivity", this.lastUserActivityCache);
    cacheRegistry.register("AuthInterceptor#lastApiKeyUse", this.lastApiKeyUseCache);
  }

  intercept() {
    return async (c: Context, next: Next) => {
      /** Read before withSpan, which makes its own child span the active one. */
      const requestSpan = trace.getActiveSpan();

      return withSpan("AuthInterceptor.intercept", async () => {
        const bearer = c.req.header("authorization");
        const apiKey = c.req.header("x-api-key");

        this.#recordAuthMethod(c, requestSpan, authMethodOf({ bearer, apiKey }));

        if (bearer && apiKey) {
          throw new BadRequest("Authorization and X-Api-Key headers are mutually exclusive");
        }

        let userId: string | null | undefined;
        if (bearer) {
          try {
            userId = await this.userAuthService.getValidUserId(bearer);
          } catch (error) {
            this.logger.warn({ event: "AUTH_TOKEN_VALIDATION_FAILED", error });
          }
        }

        if (userId) {
          const currentUser = await this.userRepository.findByUserId(userId);
          c.set("user", currentUser);
          await this.#refuseTerminatedUnlessAllowed(currentUser, c, "bearer");
          await this.auth(currentUser, c);
          return await this.#nextWithUserContext(currentUser, next);
        }

        if (apiKey) {
          const { apiKeyOutput, currentUser } = await this.#authenticateApiKey(apiKey);
          c.set("user", currentUser);
          await this.#refuseTerminatedUnlessAllowed(currentUser, c, "api_key");

          await Promise.all([currentUser ? this.markApiKeyAsUsed(apiKeyOutput) : null, this.auth(currentUser, c, apiKeyOutput)]);

          return await this.#nextWithUserContext(currentUser, next);
        }

        this.authService.ability = this.abilityService.EMPTY_ABILITY;
        return await next();
      });
    };
  }

  clearLastUserActivityCache(): void {
    this.lastUserActivityCache.clear();
  }

  #recordAuthMethod(c: Context, requestSpan: Span | undefined, authMethod: AuthMethod) {
    c.set("authMethod", authMethod);
    requestSpan?.setAttribute("auth.method", authMethod);
  }

  async #refuseTerminatedUnlessAllowed(user: UserOutput | undefined, c: Context, authMethod: AuthMethod): Promise<void> {
    if (!user || isAllowedForTerminatedAccount(authMethod, { method: c.req.method, path: c.req.path })) return;

    await this.accountStatusGuard.assertNotTerminated(user);
  }

  async #nextWithUserContext(user: UserOutput | undefined, next: Next) {
    if (!user) {
      return await next();
    }

    const activeContext = otelContext.active();
    const currentBaggage = propagation.getBaggage(activeContext) ?? propagation.createBaggage();
    const newBaggage = currentBaggage.setEntry("user.id", { value: user.id });
    const contextWithBaggage = propagation.setBaggage(activeContext, newBaggage);

    trace.getSpan(activeContext)?.setAttribute("user.id", user.id);

    return await otelContext.with(contextWithBaggage, () => next());
  }

  async #authenticateApiKey(apiKey: string) {
    try {
      const apiKeyOutput = await this.apiKeyAuthService.getAndValidateApiKeyFromHeader(apiKey);
      return { apiKeyOutput, currentUser: await this.userRepository.findById(apiKeyOutput.userId) };
    } catch (error) {
      this.logger.error(error);
      throw new Unauthorized("Invalid API key");
    }
  }

  private async auth(user: UserOutput | undefined, c: Context, apiKey?: ApiKeyOutput) {
    this.authService.currentUser = user;
    this.executionContextService.set("CURRENT_API_KEY", apiKey);
    if (user) {
      const [organizationContext] = await Promise.all([
        this.organizationContextResolver.resolve({
          user,
          apiKey,
          organizationHeader: c.req.header(ORGANIZATION_ID_HEADER),
          projectHeader: c.req.header(PROJECT_ID_HEADER)
        }),
        this.markUserAsActive(user.id)
      ]);
      this.executionContextService.set("ORGANIZATION_CONTEXT", organizationContext);
      const reservationHeader = c.req.header(RESERVATION_ID_HEADER);
      if (reservationHeader) {
        this.executionContextService.set("RESERVATION_CONTEXT", await this.reservationContextResolver.resolve({ reservationHeader, organizationContext }));
      }
      this.authService.ability = this.abilityService.getAbilityFor(this.getUserRole(user), user);
    } else {
      this.authService.ability = this.abilityService.EMPTY_ABILITY;
    }
  }

  private getUserRole(user: UserOutput) {
    return user.trial === false ? "REGULAR_PAYING_USER" : "REGULAR_USER";
  }

  private isDue(cache: LRUCache<string, Date>, id: string, now: Date): boolean {
    const lastMarkedAt = cache.get(id);
    return !lastMarkedAt || now.getTime() - lastMarkedAt.getTime() > cache.ttl;
  }

  private async markUserAsActive(userId: string) {
    const now = new Date();
    if (this.isDue(this.lastUserActivityCache, userId, now)) {
      this.lastUserActivityCache.set(userId, now);
      const httpContext = this.executionContextService.get("HTTP_CONTEXT");
      await this.userRepository.markAsActive(userId, {
        throttleTimeSeconds: LAST_USER_ACTIVITY_THROTTLE_TIME_SECONDS,
        ip: httpContext?.var.clientInfo?.ip,
        fingerprint: httpContext?.var.clientInfo?.fingerprint,
        browserId: httpContext?.var.clientInfo?.browserId
      });
    }
  }

  private async markApiKeyAsUsed({ id }: ApiKeyOutput) {
    const now = new Date();
    if (!this.isDue(this.lastApiKeyUseCache, id, now)) return;

    this.lastApiKeyUseCache.set(id, now);
    await this.apiKeyRepository.markAsUsed(id, API_KEY_USE_THROTTLE_TIME_SECONDS);
  }
}
