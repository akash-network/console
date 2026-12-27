import { faker } from "@faker-js/faker";
import { type Span, trace } from "@opentelemetry/api";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import createError, { isHttpError } from "http-errors";
import { container as globalContainer } from "tsyringe";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { type ApiKeyOutput, ApiKeyRepository } from "@src/auth/repositories/api-key/api-key.repository";
import { ApiKeyAuthService } from "@src/auth/services/api-key/api-key-auth.service";
import { ReservationContextResolver } from "@src/billing/services/reservation-context/reservation-context.resolver";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { OrganizationContextResolver } from "@src/organization/services/organization-context/organization-context.resolver";
import type { UserOutput } from "@src/user/repositories/user/user.repository";
import { UserRepository } from "@src/user/repositories/user/user.repository";
import type { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import { AbilityService } from "./ability/ability.service";
import { UserAuthTokenService } from "./user-auth-token/user-auth-token.service";
import { AuthInterceptor, TERMINATED_ACCOUNT_ALLOWED_WRITES } from "./auth.interceptor";
import { AuthService } from "./auth.service";

import { createApiKey } from "@test/seeders/api-key.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";
import { createUser } from "@test/seeders/user.seeder";

describe(AuthInterceptor.name, () => {
  describe("Regular user", () => {
    it("marks user as active once per 30 minutes", async () => {
      const { di, callInterceptor } = setup({ user: createUser() });

      await Promise.all([callInterceptor(), callInterceptor()]);
      await callInterceptor();
      await callInterceptor();

      expect(di.resolve(UserRepository).markAsActive).toHaveBeenCalledTimes(1);
    });

    it("records the address, fingerprint and browser id the request came with", async () => {
      const user = createUser();
      const { di, callInterceptor } = setup({ user });

      await callInterceptor();

      expect(di.resolve(UserRepository).markAsActive).toHaveBeenCalledWith(user.id, {
        throttleTimeSeconds: expect.any(Number),
        ip: "127.0.0.1",
        fingerprint: "123",
        browserId: "3f2b1c9a-8d4e-4b7a-9c1d-5e6f7a8b9c0d"
      });
    });

    it("marks user as active again after 30 minutes", async () => {
      const { di, callInterceptor } = setup({ user: createUser() });

      await callInterceptor();
      await callInterceptor();

      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date(Date.now() + 25 * 60 * 1000));
        await callInterceptor();
        await callInterceptor();

        vi.setSystemTime(new Date(Date.now() + 31 * 60 * 1000));
        await callInterceptor();
        await callInterceptor();

        expect(di.resolve(UserRepository).markAsActive).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("Mutually exclusive headers", () => {
    it("rejects request with both Authorization and X-Api-Key headers", async () => {
      const { callInterceptor } = setup({ bearer: "Bearer some-token", apiKey: "some-api-key" });

      const response = await callInterceptor();

      expect(response.status).toBe(400);
    });
  });

  describe("Invalid bearer token", () => {
    it("proceeds as unauthenticated when getValidUserId returns null", async () => {
      const { di, callInterceptor } = setup({ bearer: "Bearer invalid-token", tokenBehavior: "null" });

      const response = await callInterceptor();

      expect(response.status).toBe(200);
      expect(di.resolve(UserRepository).findByUserId).not.toHaveBeenCalled();
    });

    it("proceeds as unauthenticated when getValidUserId throws", async () => {
      const { di, callInterceptor } = setup({ bearer: "Bearer malformed-token", tokenBehavior: "throw" });

      const response = await callInterceptor();

      expect(response.status).toBe(200);
      expect(di.resolve(UserRepository).findByUserId).not.toHaveBeenCalled();
    });
  });

  describe("API key user", () => {
    it("marks user and its api key as active once per 30 minutes", async () => {
      const { di, callInterceptor } = setup({ apiKey: "123", user: createUser() });

      await Promise.all([callInterceptor(), callInterceptor()]);
      await callInterceptor();
      await callInterceptor();

      expect(di.resolve(UserRepository).markAsActive).toHaveBeenCalledTimes(1);
      expect(di.resolve(ApiKeyRepository).markAsUsed).toHaveBeenCalledTimes(1);
    });

    it("marks user and its api key as active again after 30 minutes", async () => {
      const { di, callInterceptor } = setup({ apiKey: "123", user: createUser() });

      await callInterceptor();
      await callInterceptor();

      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date(Date.now() + 25 * 60 * 1000));
        await callInterceptor();
        await callInterceptor();

        vi.setSystemTime(new Date(Date.now() + 31 * 60 * 1000));
        await callInterceptor();
        await callInterceptor();
        expect(di.resolve(UserRepository).markAsActive).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("API key use beside the user's other activity", () => {
    it("marks an api key as used right after its user was active in a session", async () => {
      const user = createUser();
      const apiKeyOutput = createApiKey({ userId: user.id });
      const { di, callInterceptor } = setup({ user, apiKeyOutputs: { "new-key": apiKeyOutput } });

      await callInterceptor();
      await callInterceptor({ apiKey: "new-key" });

      expect(di.resolve(ApiKeyRepository).markAsUsed).toHaveBeenCalledExactlyOnceWith(apiKeyOutput.id, 30 * 60);
    });

    it("marks each of a user's api keys as used, once per 30 minutes per key", async () => {
      const user = createUser();
      const busyKey = createApiKey({ userId: user.id });
      const newKey = createApiKey({ userId: user.id });
      const { di, callInterceptor } = setup({ user, apiKeyOutputs: { "busy-key": busyKey, "new-key": newKey } });

      await callInterceptor({ apiKey: "busy-key" });
      await callInterceptor({ apiKey: "new-key" });
      await callInterceptor({ apiKey: "busy-key" });
      await callInterceptor({ apiKey: "new-key" });

      expect(vi.mocked(di.resolve(ApiKeyRepository).markAsUsed).mock.calls.map(([id]) => id)).toEqual([busyKey.id, newKey.id]);
    });

    it("keeps marking an api key while its user stays active in a session", async () => {
      const user = createUser();
      const apiKeyOutput = createApiKey({ userId: user.id });
      const { di, callInterceptor } = setup({ user, apiKeyOutputs: { "new-key": apiKeyOutput } });
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });

      await callInterceptor({ apiKey: "new-key" });
      vi.setSystemTime(new Date(Date.now() + 31 * 60 * 1000));
      await callInterceptor();
      await callInterceptor({ apiKey: "new-key" });

      expect(di.resolve(ApiKeyRepository).markAsUsed).toHaveBeenCalledTimes(2);
    });
  });

  describe("Auth method", () => {
    it("records bearer on the request context and the request span for a session request", async () => {
      const { callInterceptor, observedAuthMethods, requestSpan } = setup({ user: createUser() });

      await callInterceptor();

      expect(observedAuthMethods).toEqual(["bearer"]);
      expect(requestSpan.setAttribute).toHaveBeenCalledWith("auth.method", "bearer");
    });

    it("records api_key on the request context and the request span for an API key request", async () => {
      const { callInterceptor, observedAuthMethods, requestSpan } = setup({ apiKey: "123", user: createUser() });

      await callInterceptor();

      expect(observedAuthMethods).toEqual(["api_key"]);
      expect(requestSpan.setAttribute).toHaveBeenCalledWith("auth.method", "api_key");
    });

    it("records api_key for a request whose API key is rejected", async () => {
      const { callInterceptor, observedAuthMethods } = setup({ apiKey: "123", user: createUser(), apiKeyBehavior: "throw" });

      const response = await callInterceptor();

      expect(response.status).toBe(401);
      expect(observedAuthMethods).toEqual(["api_key"]);
    });

    it("records api_key for a request rejected for carrying both an API key and a bearer token", async () => {
      const { callInterceptor, observedAuthMethods } = setup({ bearer: "Bearer some-token", apiKey: "some-api-key" });

      const response = await callInterceptor();

      expect(response.status).toBe(400);
      expect(observedAuthMethods).toEqual(["api_key"]);
    });

    it("records none for a request without credentials", async () => {
      const { callInterceptor, observedAuthMethods, requestSpan } = setup();

      await callInterceptor();

      expect(observedAuthMethods).toEqual(["none"]);
      expect(requestSpan.setAttribute).toHaveBeenCalledWith("auth.method", "none");
    });

    it("records the auth method on the request context when no request span is active", async () => {
      const { callInterceptor, observedAuthMethods } = setup({ user: createUser(), withoutRequestSpan: true });

      const response = await callInterceptor();

      expect(response.status).toBe(200);
      expect(observedAuthMethods).toEqual(["bearer"]);
    });
  });

  describe("Request user", () => {
    it("names the signed-in user on the request", async () => {
      const user = createUser();
      const { callInterceptor, observedUserIds } = setup({ user });

      await callInterceptor();

      expect(observedUserIds).toEqual([user.id]);
    });

    it("names the signed-in user on a request the organization context refuses", async () => {
      const user = createUser();
      const { callInterceptor, observedUserIds } = setup({ user, organizationContextRejection: createError(403, "Not a member of this organization") });

      const response = await callInterceptor();

      expect(response.status).toBe(403);
      expect(observedUserIds).toEqual([user.id]);
    });

    it("names the API key's user on a request the organization context refuses", async () => {
      const user = createUser();
      const { callInterceptor, observedUserIds } = setup({
        apiKey: "123",
        user,
        organizationContextRejection: createError(403, "Not a member of this organization")
      });

      const response = await callInterceptor();

      expect(response.status).toBe(403);
      expect(observedUserIds).toEqual([user.id]);
    });

    it.each([
      { authentication: "session", apiKey: undefined },
      { authentication: "API key", apiKey: "123" }
    ])("names the terminated user on a $authentication write it refuses", async ({ apiKey }) => {
      const user = createUser({ accountStatus: "terminated" });
      const { callInterceptor, observedUserIds } = setup({ apiKey, user });

      const response = await callInterceptor({ method: "POST" });

      expect(response.status).toBe(403);
      expect(observedUserIds).toEqual([user.id]);
    });

    it("names no user on a request whose API key is rejected", async () => {
      const { callInterceptor, observedUserIds } = setup({ apiKey: "123", user: createUser(), apiKeyBehavior: "throw" });

      const response = await callInterceptor();

      expect(response.status).toBe(401);
      expect(observedUserIds).toEqual([undefined]);
    });
  });

  describe("Terminated account", () => {
    it.each(["GET", "HEAD", "POST", "DELETE"])("rejects a %s api key request of a terminated user with account_terminated", async method => {
      const { callInterceptor, organizationContextResolver, di } = setup({
        apiKey: "123",
        user: createUser({ accountStatus: "terminated" }),
        userReason: "Fraud"
      });

      const response = await callInterceptor({ method });

      expect(response.status).toBe(403);
      expect(organizationContextResolver.resolve).not.toHaveBeenCalled();
      expect(di.resolve(ApiKeyRepository).markAsUsed).not.toHaveBeenCalled();
    });

    it("answers the api key refusal with the account_terminated code and the reason written for the user", async () => {
      const { callInterceptor } = setup({ apiKey: "123", user: createUser({ accountStatus: "terminated" }), userReason: "Fraud" });

      const response = await callInterceptor();

      expect(await response.json()).toEqual({ error: "Your account has been terminated", code: "account_terminated", data: { reason: "Fraud" } });
    });

    it("rejects the register call made with a terminated user's api key", async () => {
      const { callInterceptor } = setup({ apiKey: "123", user: createUser({ accountStatus: "terminated" }) });

      const response = await callInterceptor({ method: "POST", path: "/v1/register-user" });

      expect(response.status).toBe(403);
    });

    it.each(["GET", "HEAD"])("allows a %s for a terminated bearer user", async method => {
      const { callInterceptor, organizationContextResolver, accountStatusService } = setup({ user: createUser({ accountStatus: "terminated" }) });

      const response = await callInterceptor({ method });

      expect(response.status).toBe(200);
      expect(organizationContextResolver.resolve).toHaveBeenCalled();
      expect(accountStatusService.findUserReasonOf).not.toHaveBeenCalled();
    });

    it.each(["POST", "PUT", "DELETE"])("rejects a %s for a terminated bearer user with account_terminated", async method => {
      const { callInterceptor, organizationContextResolver } = setup({ user: createUser({ accountStatus: "terminated" }), userReason: "Fraud" });

      const response = await callInterceptor({ method });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "account_terminated", data: { reason: "Fraud" } });
      expect(organizationContextResolver.resolve).not.toHaveBeenCalled();
    });

    it("lets a terminated bearer user register again, which is how signing in lands on their account", async () => {
      const { callInterceptor } = setup({ user: createUser({ accountStatus: "terminated" }) });

      const response = await callInterceptor({ method: "POST", path: "/v1/register-user" });

      expect(response.status).toBe(200);
    });

    it("rejects a terminated bearer user's write to any other path", async () => {
      const { callInterceptor } = setup({ user: createUser({ accountStatus: "terminated" }) });

      const response = await callInterceptor({ method: "PUT", path: "/v1/register-user" });

      expect(response.status).toBe(403);
    });

    it("lists only the register call as a write a terminated account may make", () => {
      expect(TERMINATED_ACCOUNT_ALLOWED_WRITES).toEqual([{ method: "POST", path: "/v1/register-user" }]);
    });

    it.each(["active", "suspended"] as const)("lets a %s user write, by session and by api key", async accountStatus => {
      const bySession = setup({ user: createUser({ accountStatus }) });
      const byApiKey = setup({ apiKey: "123", user: createUser({ accountStatus }) });

      const responses = await Promise.all([bySession.callInterceptor({ method: "POST" }), byApiKey.callInterceptor({ method: "POST" })]);

      expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    });
  });

  describe("Organization context", () => {
    it("stores the organization context resolved for a signed-in user before building the ability", async () => {
      const user = createUser();
      const projectId = faker.string.uuid();
      const { callInterceptor, organizationContextResolver, executionContextService, abilityService, organizationContext } = setup({
        user,
        headers: { "x-organization-id": "acme", "x-project-id": projectId }
      });

      await callInterceptor();

      expect(organizationContextResolver.resolve).toHaveBeenCalledWith({ user, apiKey: undefined, organizationHeader: "acme", projectHeader: projectId });
      expect(executionContextService.set).toHaveBeenCalledWith("ORGANIZATION_CONTEXT", organizationContext);
      expect(executionContextService.set.mock.invocationCallOrder[0]).toBeLessThan(abilityService.getAbilityFor.mock.invocationCallOrder[0]);
    });

    it("stores the reservation a request names, resolved against its organization", async () => {
      const user = createUser();
      const reservationId = faker.string.uuid();
      const { callInterceptor, reservationContextResolver, executionContextService, organizationContext, reservationContext } = setup({
        user,
        headers: { "x-organization-id": "acme", "x-reservation-id": reservationId }
      });

      await callInterceptor();

      expect(reservationContextResolver.resolve).toHaveBeenCalledWith({ reservationHeader: reservationId, organizationContext });
      expect(executionContextService.set).toHaveBeenCalledWith("RESERVATION_CONTEXT", reservationContext);
    });

    it("never resolves a reservation for a request that names none", async () => {
      const { callInterceptor, reservationContextResolver, executionContextService } = setup({ user: createUser(), headers: { "x-organization-id": "acme" } });

      await callInterceptor();

      expect(reservationContextResolver.resolve).not.toHaveBeenCalled();
      expect(executionContextService.set).not.toHaveBeenCalledWith("RESERVATION_CONTEXT", expect.anything());
    });

    it("answers 403 when the reservation a request names is refused", async () => {
      const { callInterceptor, executionContextService } = setup({
        user: createUser(),
        headers: { "x-organization-id": "acme", "x-reservation-id": faker.string.uuid() },
        reservationContextRejection: createError(403, "This reservation isn't available to this team")
      });

      const response = await callInterceptor();

      expect(response.status).toBe(403);
      expect(executionContextService.set).not.toHaveBeenCalledWith("RESERVATION_CONTEXT", expect.anything());
    });

    it("resolves an API key request with the organization and project the key is bound to", async () => {
      const user = createUser();
      const apiKeyOutput = createApiKey({ userId: user.id, organizationId: faker.string.uuid(), projectId: faker.string.uuid() });
      const { callInterceptor, organizationContextResolver, executionContextService, organizationContext } = setup({ apiKey: "123", user, apiKeyOutput });

      const response = await callInterceptor();

      expect(response.status).toBe(200);
      expect(organizationContextResolver.resolve).toHaveBeenCalledWith({ user, apiKey: apiKeyOutput, organizationHeader: undefined, projectHeader: undefined });
      expect(executionContextService.set).toHaveBeenCalledWith("ORGANIZATION_CONTEXT", organizationContext);
    });

    it("keeps the API key a request authenticated with for the rest of the request", async () => {
      const user = createUser();
      const apiKeyOutput = createApiKey({ userId: user.id, projectId: faker.string.uuid() });
      const { callInterceptor, executionContextService } = setup({ apiKey: "123", user, apiKeyOutput });

      await callInterceptor();

      expect(executionContextService.set).toHaveBeenCalledWith("CURRENT_API_KEY", apiKeyOutput);
    });

    it("keeps no API key for a signed-in request", async () => {
      const { callInterceptor, executionContextService } = setup({ user: createUser() });

      await callInterceptor();

      expect(executionContextService.set).toHaveBeenCalledWith("CURRENT_API_KEY", undefined);
    });

    it("answers an API key request with the organization context's rejection rather than as an invalid key", async () => {
      const { callInterceptor, abilityService } = setup({ apiKey: "123", user: createUser(), organizationContextRejection: createError(400, "Mismatch") });

      const response = await callInterceptor();

      expect(response.status).toBe(400);
      expect(abilityService.getAbilityFor).not.toHaveBeenCalled();
    });

    it("answers a signed-in request with the organization context's rejection", async () => {
      const { callInterceptor } = setup({ user: createUser(), organizationContextRejection: createError(403, "Forbidden") });

      const response = await callInterceptor();

      expect(response.status).toBe(403);
    });

    it("resolves no organization context for an anonymous request", async () => {
      const { callInterceptor, organizationContextResolver, executionContextService } = setup();

      const response = await callInterceptor();

      expect(response.status).toBe(200);
      expect(organizationContextResolver.resolve).not.toHaveBeenCalled();
      expect(executionContextService.set).not.toHaveBeenCalled();
    });
  });

  function setup(input?: SetupInput) {
    const di = globalContainer.createChildContainer();
    const requestSpan = mock<Span>();
    const getActiveSpan = vi.spyOn(trace, "getActiveSpan").mockReturnValue(input?.withoutRequestSpan ? undefined : requestSpan);
    onTestFinished(() => getActiveSpan.mockRestore());
    const observedAuthMethods: unknown[] = [];
    const observedUserIds: unknown[] = [];

    const abilityService = mock<AbilityService>();
    di.registerInstance(AbilityService, abilityService);
    const organizationContext = createOrganizationContext();
    const organizationContextResolver = mock<OrganizationContextResolver>({
      resolve: input?.organizationContextRejection
        ? vi.fn().mockRejectedValue(input.organizationContextRejection)
        : vi.fn().mockResolvedValue(organizationContext)
    });
    di.registerInstance(OrganizationContextResolver, organizationContextResolver);
    const reservationContext = { reservationId: faker.string.uuid(), walletId: faker.number.int({ min: 1, max: 10_000 }) };
    const reservationContextResolver = mock<ReservationContextResolver>({
      resolve: input?.reservationContextRejection ? vi.fn().mockRejectedValue(input.reservationContextRejection) : vi.fn().mockResolvedValue(reservationContext)
    });
    di.registerInstance(ReservationContextResolver, reservationContextResolver);
    di.registerInstance(
      UserRepository,
      mock<UserRepository>({
        findByUserId: vi.fn().mockImplementation(async () => input?.user ?? createUser()),
        findById: vi.fn().mockImplementation(async () => input?.user ?? createUser()),
        markAsActive: vi.fn()
      })
    );
    di.registerInstance(AuthService, mock());
    di.registerInstance(
      UserAuthTokenService,
      mock<UserAuthTokenService>({
        getValidUserId: vi.fn().mockImplementation(async () => {
          if (input?.tokenBehavior === "throw") {
            throw new Error("Invalid token");
          }
          if (input?.tokenBehavior === "null") {
            return null;
          }
          return input?.apiKey ? undefined : input?.user?.userId;
        })
      })
    );
    di.registerInstance(ApiKeyRepository, mock());
    di.registerInstance(
      ApiKeyAuthService,
      mock<ApiKeyAuthService>({
        getAndValidateApiKeyFromHeader: vi.fn().mockImplementation(async (apiKey: string) => {
          if (input?.apiKeyBehavior === "throw") {
            throw new Error("Invalid API key");
          }
          return input?.apiKeyOutputs?.[apiKey] ?? input?.apiKeyOutput ?? { id: "123", userId: input?.user?.id };
        })
      })
    );
    const accountStatusService = mock<AccountStatusService>({ findUserReasonOf: vi.fn().mockResolvedValue(input?.userReason ?? null) });
    di.registerInstance(AccountStatusGuard, new AccountStatusGuard(mock<UserRepository>(), accountStatusService));
    di.register(AuthInterceptor, { useClass: AuthInterceptor });
    const executionContextService = mock<ExecutionContextService>({
      get: key =>
        (
          ({
            HTTP_CONTEXT: {
              var: {
                clientInfo: {
                  ip: "127.0.0.1",
                  fingerprint: "123",
                  browserId: "3f2b1c9a-8d4e-4b7a-9c1d-5e6f7a8b9c0d"
                }
              }
            }
          }) as any
        )[key]
    });
    di.register(ExecutionContextService, { useValue: executionContextService });

    const app = new Hono<{ Variables: { authMethod?: string; user?: UserOutput } }>()
      .onError((error, c) => {
        if (isHttpError(error)) {
          return c.json({ error: error.message, code: error.errorCode, data: error.data }, { status: error.status as ContentfulStatusCode });
        }
        throw error;
      })
      .use(async (c, next) => {
        await next();
        observedAuthMethods.push(c.get("authMethod"));
        observedUserIds.push(c.get("user")?.id);
      })
      .use(di.resolve(AuthInterceptor).intercept())
      .get("/", c => c.text("Ok"))
      .on(["HEAD", "POST", "PUT", "DELETE"], "/", c => c.text("Ok"))
      .post("/v1/register-user", c => c.text("Ok"));
    const headers: Record<string, string> = { ...input?.headers };

    if (input?.bearer) {
      headers.authorization = input.bearer;
    } else if (input?.user && !input?.apiKey) {
      headers.authorization = `Bearer ${input.user.userId}`;
    }

    if (input?.apiKey) {
      headers["x-api-key"] = input.apiKey;
    }

    return {
      di,
      abilityService,
      executionContextService,
      organizationContextResolver,
      organizationContext,
      reservationContextResolver,
      reservationContext,
      requestSpan,
      observedAuthMethods,
      observedUserIds,
      accountStatusService,
      callInterceptor: (request: { method?: string; path?: string; apiKey?: string } = {}) =>
        app.request(request.path ?? "/", { method: request.method ?? "GET", headers: request.apiKey ? { "x-api-key": request.apiKey } : headers })
    };
  }

  interface SetupInput {
    user?: UserOutput;
    apiKey?: string;
    bearer?: string;
    tokenBehavior?: "null" | "throw";
    apiKeyBehavior?: "throw";
    withoutRequestSpan?: boolean;
    apiKeyOutput?: ApiKeyOutput;
    apiKeyOutputs?: Record<string, ApiKeyOutput>;
    headers?: Record<string, string>;
    organizationContextRejection?: Error;
    reservationContextRejection?: Error;
    userReason?: string;
  }
});
