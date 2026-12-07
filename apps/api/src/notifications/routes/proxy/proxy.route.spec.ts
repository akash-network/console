import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { createAdaptorServer } from "@hono/node-server";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { ApiKeyOutput } from "@src/auth/repositories/api-key/api-key.repository";
import type { AuthService } from "@src/auth/services/auth.service";
import type { VerifiedEmailService } from "@src/auth/services/verified-email/verified-email.service";
import type { UserWalletRepository } from "@src/billing/repositories";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { AppContext, AppEnv } from "@src/core/types/app-context";
import type { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { NotificationsConfig } from "@src/notifications/config/env.config";
import { createProxy } from "@src/notifications/routes/proxy/proxy.route";
import type { OrganizationContext } from "@src/organization/types/organization-context";

import { createAkashAddress } from "@test/seeders";
import { createApiKey } from "@test/seeders/api-key.seeder";
import { createProjectsScope } from "@test/seeders/organization-context.seeder";

describe("createProxy", () => {
  it("builds correct proxy handler for POST request", async () => {
    const { handler, context, fetchMock, authService, userId, owner, fullUrl, body } = setupProxyTest();

    const result = await handler(context);

    expect(authService.throwUnlessCan).toHaveBeenCalledWith("manage", "Alert");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://proxy.example" + new URL(fullUrl).pathname + new URL(fullUrl).search,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(body),
        headers: expect.objectContaining({
          "x-user-id": userId,
          "x-owner-address": owner,
          "content-type": "application/json"
        })
      })
    );

    expect(result.status).toBe(200);
  });

  it("checks read access to NotificationChannel inferred from the URL and omits body for GET", async () => {
    const { handler, context, fetchMock, authService, userId, fullUrl } = setupProxyTest({ method: "GET" });

    context.req.text = async () => {
      throw new Error("should not be called for GET");
    };

    const result = await handler(context);

    expect(authService.throwUnlessCan).toHaveBeenCalledWith("read", "NotificationChannel");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://proxy.example" + new URL(fullUrl).pathname + new URL(fullUrl).search,
      expect.objectContaining({
        method: "GET",
        body: undefined,
        headers: expect.objectContaining({
          "x-user-id": userId
        })
      })
    );

    expect(result.status).toBe(204);
  });

  it("forwards the identity it minted for the caller in place of every identity header the client sent", async () => {
    const { handler, context, fetchMock, userId, owner } = setupProxyTest({
      method: "GET",
      clientHeaders: {
        "x-user-id": faker.string.uuid(),
        "x-owner-address": createAkashAddress(),
        "x-organization-id": faker.string.uuid(),
        "x-organization-role": "owner",
        "x-project-scope": "all",
        "x-project-id": faker.string.uuid(),
        "x-user-email": faker.internet.email(),
        "x-user-email-verified": "true"
      }
    });

    await handler(context);

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: { "x-custom": expect.any(String), "x-user-id": userId, "x-owner-address": owner }
      })
    );
  });

  it.each([
    { method: "POST", path: "/v1/notification-channels" },
    { method: "PATCH", path: "/v1/notification-channels/channel-1" }
  ])("mints the account email Auth0 reports verified for a $method of $path", async ({ method, path }) => {
    const { handler, context, fetchMock, verifiedEmailService } = setupProxyTest({
      method,
      path,
      currentUser: { userId: "auth0|owner", email: "owner@example.com", emailVerified: false },
      verifiedEmail: "owner@example.com"
    });

    await handler(context);

    expect(verifiedEmailService.getVerifiedEmail).toHaveBeenCalledWith("auth0|owner");
    const headers = forwardedHeaders(fetchMock);
    expect(headers["x-user-email"]).toBe("owner@example.com");
    expect(headers["x-user-email-verified"]).toBe("true");
  });

  it("mints the account email as unverified when Auth0 reports none verified, whatever the user row says", async () => {
    const { handler, context, fetchMock } = setupProxyTest({
      path: "/v1/notification-channels",
      currentUser: { userId: "auth0|owner", email: "owner@example.com", emailVerified: true },
      verifiedEmail: null
    });

    await handler(context);

    const headers = forwardedHeaders(fetchMock);
    expect(headers["x-user-email"]).toBe("owner@example.com");
    expect(headers["x-user-email-verified"]).toBe("false");
  });

  it("asks Auth0 nothing and mints no account email for a user without an Auth0 id", async () => {
    const { handler, context, fetchMock, verifiedEmailService } = setupProxyTest({ path: "/v1/notification-channels", currentUser: { userId: null } });

    await handler(context);

    expect(verifiedEmailService.getVerifiedEmail).not.toHaveBeenCalled();
    expect(forwardedHeaders(fetchMock)).not.toHaveProperty("x-user-email-verified");
  });

  it.each([
    { method: "GET", path: "/v1/notification-channels" },
    { method: "DELETE", path: "/v1/notification-channels/channel-1" },
    { method: "POST", path: "/v1/alerts" }
  ])("asks Auth0 nothing for a $method of $path", async ({ method, path }) => {
    const { handler, context, fetchMock, verifiedEmailService } = setupProxyTest({
      method,
      path,
      currentUser: { userId: "auth0|owner", email: "owner@example.com" }
    });

    await handler(context);

    expect(verifiedEmailService.getVerifiedEmail).not.toHaveBeenCalled();
    expect(forwardedHeaders(fetchMock)).not.toHaveProperty("x-user-email");
  });

  it("mints the organization, role and project scope", async () => {
    const organizationContext = createOrganizationContext({
      role: "member",
      projectScope: createProjectsScope([faker.string.uuid()])
    });
    const { handler, context, fetchMock } = setupProxyTest({ method: "GET", organizationContext });

    await handler(context);

    expect(forwardedHeaders(fetchMock)).toMatchObject({
      "x-organization-id": organizationContext.organizationId,
      "x-organization-role": "member",
      "x-project-scope": JSON.stringify(organizationContext.projectScope)
    });
  });

  it("mints the project of a deployment filed in the active organization when writing its alerts", async () => {
    const organizationContext = createOrganizationContext({});
    const projectId = faker.string.uuid();
    const { handler, context, fetchMock, deploymentSettingRepository } = setupProxyTest({
      path: "/v1/deployment-alerts/1234",
      organizationContext,
      filedProjectId: projectId
    });

    await handler(context);

    expect(deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).toHaveBeenCalledWith(organizationContext.organizationId, ["1234"]);
    expect(forwardedHeaders(fetchMock)["x-project-id"]).toBe(projectId);
  });

  it("mints no project for a deployment filed in no project", async () => {
    const { handler, context, fetchMock } = setupProxyTest({
      path: "/v1/deployment-alerts/1234",
      organizationContext: createOrganizationContext({}),
      filedProjectId: null
    });

    await handler(context);

    expect(forwardedHeaders(fetchMock)).not.toHaveProperty("x-project-id");
  });

  it("mints no project for a deployment the active organization holds no row for", async () => {
    const { handler, context, fetchMock } = setupProxyTest({
      path: "/v1/deployment-alerts/1234",
      organizationContext: createOrganizationContext({})
    });

    await handler(context);

    expect(forwardedHeaders(fetchMock)).not.toHaveProperty("x-project-id");
  });

  it("looks up no project when reading deployment alerts or writing other alerts", async () => {
    const organizationContext = createOrganizationContext({});
    const filedProjectId = faker.string.uuid();
    const read = setupProxyTest({ method: "GET", path: "/v1/deployment-alerts/1234", organizationContext, filedProjectId });
    const write = setupProxyTest({ path: "/v1/alerts", organizationContext, filedProjectId });

    await read.handler(read.context);
    await write.handler(write.context);

    expect(read.deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).not.toHaveBeenCalled();
    expect(write.deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).not.toHaveBeenCalled();
    expect(forwardedHeaders(write.fetchMock)).not.toHaveProperty("x-project-id");
  });

  describe("when the caller's scope is limited to some projects", () => {
    it.each(["/v1/deployment-alerts/1234/", "/v1/deployment-alerts/1234//", "/v1/alerts/?dseq=1234", "/v1/alerts//?dseq=1234"])(
      "answers 404 without forwarding a read of %s outside the scope",
      async path => {
        const organizationContext = memberContext([faker.string.uuid()]);
        const { handler, context, fetchMock, deploymentSettingRepository } = setupProxyTest({ method: "GET", path, organizationContext });

        await expect(handler(context)).rejects.toMatchObject({ status: 404 });
        expect(deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).toHaveBeenCalledWith(organizationContext.organizationId, ["1234"]);
        expect(fetchMock).not.toHaveBeenCalled();
      }
    );

    it.each(["/v1/deployment-alerts/1234/", "/v1/alerts/"])(
      "answers 404 without forwarding a write on %s naming a deployment outside the scope",
      async path => {
        const organizationContext = memberContext([faker.string.uuid()]);
        const { handler, context, fetchMock, deploymentSettingRepository } = setupProxyTest({
          path,
          organizationContext,
          body: { data: { params: { dseq: "1234" } } },
          filedProjectId: faker.string.uuid()
        });

        await expect(handler(context)).rejects.toMatchObject({ status: 404 });
        expect(deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).toHaveBeenCalledWith(organizationContext.organizationId, ["1234"]);
        expect(fetchMock).not.toHaveBeenCalled();
      }
    );

    it("answers 404 without forwarding a read of a deployment filed in a project outside the scope", async () => {
      const organizationContext = memberContext([faker.string.uuid()]);
      const { handler, context, fetchMock, deploymentSettingRepository } = setupProxyTest({
        method: "GET",
        path: "/v1/deployment-alerts/1234",
        organizationContext,
        filedProjectId: faker.string.uuid()
      });

      await expect(handler(context)).rejects.toMatchObject({ status: 404 });
      expect(deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).toHaveBeenCalledWith(organizationContext.organizationId, ["1234"]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("forwards a read of a deployment filed in a project the member only views", async () => {
      const projectId = faker.string.uuid();
      const { handler, context, fetchMock } = setupProxyTest({
        method: "GET",
        path: "/v1/deployment-alerts/1234",
        organizationContext: memberContext([projectId], { writableProjectIds: [] }),
        filedProjectId: projectId
      });

      await handler(context);

      expect(fetchMock).toHaveBeenCalled();
      expect(forwardedHeaders(fetchMock)).not.toHaveProperty("x-project-id");
    });

    it("answers 404 without forwarding a read of the alerts filtered on a deployment outside the scope", async () => {
      const { handler, context, fetchMock, deploymentSettingRepository } = setupProxyTest({
        method: "GET",
        path: "/v1/alerts?dseq=1234",
        organizationContext: memberContext([faker.string.uuid()])
      });

      await expect(handler(context)).rejects.toMatchObject({ status: 404 });
      expect(deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).toHaveBeenCalledWith(expect.any(String), ["1234"]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      { case: "filed in a project outside the scope", projectId: faker.string.uuid() },
      { case: "filed in no project", projectId: null }
    ])("answers 404 without forwarding a write on a deployment $case", async ({ projectId }) => {
      const { handler, context, fetchMock } = setupProxyTest({
        path: "/v1/deployment-alerts/1234",
        organizationContext: memberContext([faker.string.uuid()]),
        filedProjectId: projectId
      });

      await expect(handler(context)).rejects.toMatchObject({ status: 404 });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each(["/v1/deployment-alerts/1234", "/v1/alerts"])(
      "answers 403 without forwarding a write on %s naming a deployment the member only views",
      async path => {
        const projectId = faker.string.uuid();
        const { handler, context, fetchMock } = setupProxyTest({
          path,
          organizationContext: memberContext([projectId], { writableProjectIds: [] }),
          body: { data: { params: { dseq: "1234" } } },
          filedProjectId: projectId
        });

        await expect(handler(context)).rejects.toMatchObject({ status: 403 });
        expect(fetchMock).not.toHaveBeenCalled();
      }
    );

    it("files a new alert naming a deployment of the scope into its project", async () => {
      const projectId = faker.string.uuid();
      const organizationContext = memberContext([projectId]);
      const { handler, context, fetchMock, deploymentSettingRepository } = setupProxyTest({
        path: "/v1/alerts",
        organizationContext,
        body: { data: { params: { dseq: "1234" } } },
        filedProjectId: projectId
      });

      await handler(context);

      expect(deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).toHaveBeenCalledWith(organizationContext.organizationId, ["1234"]);
      expect(forwardedHeaders(fetchMock)["x-project-id"]).toBe(projectId);
    });

    it("answers 404 without forwarding a new alert naming a deployment outside the scope", async () => {
      const { handler, context, fetchMock } = setupProxyTest({
        path: "/v1/alerts",
        organizationContext: memberContext([faker.string.uuid()]),
        body: { data: { params: { dseq: "1234" } } },
        filedProjectId: faker.string.uuid()
      });

      await expect(handler(context)).rejects.toMatchObject({ status: 404 });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([{ data: { params: { dseq: 1234 } } }, "not json"])("looks up no deployment for an alert body that names none (%j)", async body => {
      const { handler, context, fetchMock, deploymentSettingRepository } = setupProxyTest({
        path: "/v1/alerts",
        organizationContext: memberContext([faker.string.uuid()]),
        body
      });

      await handler(context);

      expect(deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalled();
    });

    function memberContext(projectIds: string[], levels?: { writableProjectIds?: string[] }): OrganizationContext {
      return createOrganizationContext({ role: "member", projectScope: createProjectsScope(projectIds, levels) });
    }
  });

  describe("when a key bound to a project reads notification channels", () => {
    it("answers each listed channel with its id, name and type only, keeping the pagination", async () => {
      const [first, second] = [createChannel(), createChannel()];
      const pagination = { page: 1, limit: 10, total: 2, totalPages: 1, hasNextPage: false, hasPreviousPage: false };
      const { handler, context } = setupProxyTest({
        method: "GET",
        apiKey: createApiKey({ projectId: faker.string.uuid() }),
        upstream: Response.json({ data: [first, second], pagination })
      });

      const result = await handler(context);

      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ data: [channelSummaryOf(first), channelSummaryOf(second)], pagination });
    });

    it("answers the channel it reads by id with its id, name and type only", async () => {
      const channel = createChannel();
      const { handler, context } = setupProxyTest({
        method: "GET",
        path: `/v1/notification-channels/${channel.id}`,
        apiKey: createApiKey({ projectId: faker.string.uuid() }),
        upstream: Response.json({ data: channel })
      });

      const result = await handler(context);

      expect(await result.json()).toEqual({ data: channelSummaryOf(channel) });
    });

    it("passes an error answer through unchanged", async () => {
      const { handler, context } = setupProxyTest({
        method: "GET",
        path: `/v1/notification-channels/${faker.string.uuid()}`,
        apiKey: createApiKey({ projectId: faker.string.uuid() }),
        upstream: Response.json({ message: "Notification channel not found" }, { status: 404 })
      });

      const result = await handler(context);

      expect(result.status).toBe(404);
      expect(await result.json()).toEqual({ message: "Notification channel not found" });
    });

    it("passes a HEAD answer through unchanged", async () => {
      const { handler, context } = setupProxyTest({
        method: "HEAD",
        path: "/v1/notification-channels",
        apiKey: createApiKey({ projectId: faker.string.uuid() }),
        upstream: new Response(null, { status: 200 })
      });

      const result = await handler(context);

      expect(result.status).toBe(200);
      expect(result.body).toBeNull();
    });

    it("passes the alerts it reads through unchanged", async () => {
      const alerts = { data: [{ id: faker.string.uuid(), notificationChannelId: faker.string.uuid(), config: { threshold: 1 } }] };
      const { handler, context } = setupProxyTest({
        method: "GET",
        path: "/v1/alerts",
        apiKey: createApiKey({ projectId: faker.string.uuid() }),
        upstream: Response.json(alerts)
      });

      const result = await handler(context);

      expect(await result.json()).toEqual(alerts);
    });
  });

  it.each([
    { caller: "a signed-in session", apiKey: undefined },
    { caller: "a key bound to no project", apiKey: createApiKey({ projectId: null }) }
  ])("answers $caller every field of the listed channels", async ({ apiKey }) => {
    const listed = { data: [createChannel()] };
    const { handler, context } = setupProxyTest({ method: "GET", apiKey, upstream: Response.json(listed) });

    const result = await handler(context);

    expect(await result.json()).toEqual(listed);
  });

  it("looks up no project without an organization context", async () => {
    const { handler, context, deploymentSettingRepository } = setupProxyTest({ path: "/v1/deployment-alerts/1234" });

    await handler(context);

    expect(deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).not.toHaveBeenCalled();
  });

  it("answers with the upstream status, status text, headers and body", async () => {
    const { handler, context } = setupProxyTest({
      upstream: new Response("I'm a teapot", { status: 418, statusText: "Short and stout", headers: { "x-upstream": "teapot" } })
    });

    const result = await handler(context);

    expect(result.status).toBe(418);
    expect(result.statusText).toBe("Short and stout");
    expect(result.headers.get("x-upstream")).toBe("teapot");
    expect(await result.text()).toBe("I'm a teapot");
  });

  describe("when served behind a middleware that already started the response", () => {
    it("answers with what the notifications service answered, keeping the middleware's headers", async () => {
      const alert = { data: { id: faker.string.uuid() } };
      const { baseUrl } = await setupServedProxy({
        upstream: { status: 201, headers: { "content-type": "application/json", "x-upstream": "alerts" }, body: JSON.stringify(alert) }
      });

      const response = await fetch(`${baseUrl}/v1/alerts`, { method: "POST", body: JSON.stringify({ data: {} }) });

      expect(response.status).toBe(201);
      expect(response.headers.get("x-upstream")).toBe("alerts");
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(await response.json()).toEqual(alert);
    });

    it("passes an error answer to a project-bound key's channel read through", async () => {
      const notFound = { message: "Notification channel not found" };
      const { baseUrl } = await setupServedProxy({
        apiKey: createApiKey({ projectId: faker.string.uuid() }),
        upstream: { status: 404, headers: { "content-type": "application/json" }, body: JSON.stringify(notFound) }
      });

      const response = await fetch(`${baseUrl}/v1/notification-channels/${faker.string.uuid()}`);

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(notFound);
    });
  });

  function createChannel() {
    return {
      id: faker.string.uuid(),
      userId: faker.string.uuid(),
      name: faker.word.words(2),
      type: "email",
      config: { addresses: [faker.internet.email()] },
      isDefault: false,
      timezone: null
    };
  }

  function channelSummaryOf({ id, name, type }: ReturnType<typeof createChannel>) {
    return { id, name, type };
  }

  function forwardedHeaders(fetchMock: ReturnType<typeof vi.fn>): Record<string, string> {
    return fetchMock.mock.calls[0][1].headers;
  }

  function createOrganizationContext(overrides: Partial<OrganizationContext>): OrganizationContext {
    return {
      organizationId: faker.string.uuid(),
      organizationType: "team",
      role: "owner",
      projectScope: { kind: "all" },
      ...overrides
    };
  }

  type SetupOptions = {
    method?: string;
    path?: string;
    clientHeaders?: Record<string, string>;
    organizationContext?: OrganizationContext;
    filedProjectId?: string | null;
    body?: unknown;
    apiKey?: ApiKeyOutput;
    upstream?: Response;
    currentUser?: { userId?: string | null; email?: string | null; emailVerified?: boolean };
    verifiedEmail?: string | null;
    notificationsApiBaseUrl?: string;
    fetchFn?: typeof fetch;
  };

  function setupProxyTest(options: SetupOptions = {}) {
    const method = options.method ?? "POST";
    const path = options.path ?? (method === "GET" ? "/v1/notification-channels" : "/v1/alerts");
    const fullUrl = `http://localhost${path}${path.includes("?") ? "&" : "?"}q=${faker.string.alpha(5)}`;
    const body = options.body ?? { data: faker.lorem.word() };
    const userId = faker.string.uuid();

    const authService = mock<AuthService>({
      currentUser: { id: userId, userId: null, email: null, emailVerified: false, ...options.currentUser },
      throwUnlessCan: vi.fn().mockReturnValue(undefined)
    });
    const owner = createAkashAddress();

    const userWalletRepository = mock<UserWalletRepository>({
      async findOneUsedBy() {
        return {
          address: owner
        } as any;
      }
    });

    const config: NotificationsConfig = {
      NOTIFICATIONS_API_BASE_URL: options.notificationsApiBaseUrl ?? "https://proxy.example"
    };

    const fetchMock = vi.fn().mockResolvedValue(options.upstream ?? new Response(null, { status: method === "GET" ? 204 : 200 }));

    const executionContextService = mock<ExecutionContextService>();
    executionContextService.get.calledWith("ORGANIZATION_CONTEXT").mockReturnValue(options.organizationContext);
    executionContextService.get.calledWith("CURRENT_API_KEY").mockReturnValue(options.apiKey);
    const deploymentSettingRepository = mock<DeploymentSettingRepository>();
    deploymentSettingRepository.findProjectIdsInOrganizationByDseqs.mockResolvedValue(
      options.filedProjectId === undefined ? new Map() : new Map([["1234", options.filedProjectId]])
    );

    const verifiedEmailService = mock<VerifiedEmailService>();
    verifiedEmailService.getVerifiedEmail.mockResolvedValue(options.verifiedEmail ?? null);

    const handler = createProxy({
      authService,
      userWalletRepository,
      deploymentSettingRepository,
      executionContextService,
      verifiedEmailService,
      config,
      fetchFn: options.fetchFn ?? fetchMock
    });

    const context = {
      req: {
        method,
        url: fullUrl,
        raw: {
          headers: new Headers({ "x-custom": faker.internet.domainWord(), ...options.clientHeaders })
        },
        text: async () => (typeof body === "string" ? body : JSON.stringify(body))
      },
      get: vi.fn().mockReturnValue(undefined)
    } as unknown as AppContext;

    return {
      handler,
      context,
      fetchMock,
      authService,
      deploymentSettingRepository,
      verifiedEmailService,
      userId,
      owner,
      fullUrl,
      body
    };
  }

  async function setupServedProxy(input: { apiKey?: ApiKeyOutput; upstream: { status: number; headers: Record<string, string>; body: string } }) {
    const notificationsApi = createServer((_request, response) => {
      response.writeHead(input.upstream.status, input.upstream.headers).end(input.upstream.body);
    });
    const { handler } = setupProxyTest({ apiKey: input.apiKey, notificationsApiBaseUrl: await listenOnFreePort(notificationsApi), fetchFn: fetch });

    const app = new Hono<AppEnv>();
    app.use(cors());
    app.all("*", handler);
    const baseUrl = await listenOnFreePort(createAdaptorServer({ fetch: app.fetch }) as Server);

    return { baseUrl };
  }

  async function listenOnFreePort(server: Server) {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>(resolve => server.close(() => resolve())));

    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
});
