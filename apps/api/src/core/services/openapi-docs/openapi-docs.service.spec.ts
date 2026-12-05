import { mock } from "@akashnetwork/dev-config/test/mock";
import { z as openApiZ } from "@hono/zod-openapi";
import { z } from "@hono/zod-openapi";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import type { CoreConfig } from "@src/core/providers/config.provider";
import type { NotificationsConfig } from "@src/notifications/config/env.config";
import { createRoute, HIDDEN_ROUTES, ORGANIZATION_AWARE_OPEN_ROUTES, UNDOCUMENTED_REQUEST_FIELDS } from "../../lib/create-route/create-route";
import { OpenApiHonoHandler } from "../open-api-hono-handler/open-api-hono-handler";
import { OpenApiDocsService } from "./openapi-docs.service";
import { SECURITY_BEARER_OR_API_KEY, SECURITY_NONE } from "./openapi-security";

describe("OpenApiDocsService", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    // buildHandler mutates the process-wide HIDDEN_ROUTES set; clear it so tests stay isolated.
    HIDDEN_ROUTES.clear();
    UNDOCUMENTED_REQUEST_FIELDS.clear();
    ORGANIZATION_AWARE_OPEN_ROUTES.clear();
  });

  it("loads the notifications spec from disk when source = file", async () => {
    const notificationsSpec = {
      openapi: "3.0.0",
      info: { title: "Notif", version: "1.0.0" },
      paths: {
        "/v1/alerts": {
          get: {
            operationId: "listAlerts",
            tags: ["v1"],
            responses: { "200": { description: "ok" } }
          }
        }
      },
      components: { schemas: {} }
    };

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "notif-spec-"));
    const tmpFile = path.join(tmpDir, "swagger.json");
    await fs.writeFile(tmpFile, JSON.stringify(notificationsSpec), "utf8");

    try {
      const { service } = setup({ notificationsSwaggerPath: tmpFile });
      const docs = await service.generateDocs([], { scope: "full", source: "file" });

      expect(docs.paths["/v1/alerts"]).toBeDefined();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("returns docs without external paths when source = file and notifications swagger missing", async () => {
    const { service } = setup({ notificationsSwaggerPath: "/does/not/exist.json" });
    const docs = await service.generateDocs([], { scope: "full", source: "file" });

    expect(docs.paths).toEqual({});
  });

  it("ignores notifications spec when scope = console", async () => {
    const { service } = setup({ notificationsSwaggerPath: "/anything.json" });
    const docs = await service.generateDocs([], { scope: "console", source: "file" });

    expect(docs.paths).toEqual({});
  });

  it("defaults to source = http when no source is specified", async () => {
    fetchMock.mockResolvedValueOnce({
      json: async () => ({
        openapi: "3.0.0",
        info: { title: "Notif", version: "1.0.0" },
        paths: {},
        components: { schemas: {} }
      })
    });

    const { service } = setup({ notificationsSwaggerPath: "/should-not-be-read" });
    await service.generateDocs([], { scope: "full" });

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("returns docs without external paths when NOTIFICATIONS_SWAGGER_PATH is missing", async () => {
    const { service } = setup({ notificationsSwaggerPath: "" });
    const docs = await service.generateDocs([], { scope: "full", source: "file" });

    expect(docs.paths).toEqual({});
  });

  it("returns docs without external paths when the HTTP fetch fails", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network down"));

    const { service } = setup({});
    const docs = await service.generateDocs([], { scope: "full", source: "http" });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(docs.paths).toEqual({});
  });

  it("does not return a cached file-source spec when the next call uses source = http", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "notif-spec-"));
    const tmpFile = path.join(tmpDir, "swagger.json");
    await fs.writeFile(
      tmpFile,
      JSON.stringify({
        openapi: "3.0.0",
        info: { title: "Notif", version: "1.0.0" },
        paths: {
          "/v1/from-file": {
            get: { operationId: "fromFile", tags: ["v1"], responses: { "200": { description: "ok" } } }
          }
        },
        components: { schemas: {} }
      }),
      "utf8"
    );

    try {
      fetchMock.mockResolvedValueOnce({
        json: async () => ({
          openapi: "3.0.0",
          info: { title: "Notif", version: "1.0.0" },
          paths: {
            "/v1/from-http": {
              get: { operationId: "fromHttp", tags: ["v1"], responses: { "200": { description: "ok" } } }
            }
          },
          components: { schemas: {} }
        })
      });

      const { service } = setup({ notificationsSwaggerPath: tmpFile });

      const fileDocs = await service.generateDocs([], { scope: "full", source: "file" });
      expect(fileDocs.paths["/v1/from-file"]).toBeDefined();

      const httpDocs = await service.generateDocs([], { scope: "full", source: "http" });
      expect(httpDocs.paths["/v1/from-http"]).toBeDefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("excludes routes flagged hiddenInOpenApiDocs from the served spec by default", async () => {
    const { service } = setup({});

    const docs = await service.generateDocs([buildHandler()], { scope: "console" });

    expect(docs.paths["/v1/test-visible"]).toBeDefined();
    expect(docs.paths["/v1/test-hidden"]).toBeUndefined();
  });

  it("includes routes flagged hiddenInOpenApiDocs when includeHidden is true", async () => {
    const { service } = setup({});

    const docs = await service.generateDocs([buildHandler()], { scope: "console", includeHidden: true });

    expect(docs.paths["/v1/test-visible"]).toBeDefined();
    expect(docs.paths["/v1/test-hidden"]).toBeDefined();
  });

  it("does not serve a cached includeHidden spec to a subsequent public request", async () => {
    const { service } = setup({});
    const handler = buildHandler();

    const sdkDocs = await service.generateDocs([handler], { scope: "console", includeHidden: true });
    expect(sdkDocs.paths["/v1/test-hidden"]).toBeDefined();

    const publicDocs = await service.generateDocs([handler], { scope: "console" });
    expect(publicDocs.paths["/v1/test-hidden"]).toBeUndefined();
  });

  it("keeps every method of a path that several handlers declare", async () => {
    const { service } = setup({});

    const docs = await service.generateDocs(buildSharedPathHandlers(), { scope: "console" });

    expect(Object.keys(docs.paths["/v1/test-shared-path"]).sort()).toEqual(["get", "post"]);
  });

  describe("named schemas", () => {
    it("publishes the named schemas a served route refers to, nested ones included", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildNamedSchemaHandler()], { scope: "console" });

      expect(docs.components?.schemas).toEqual({
        TestVisibleResponse: expect.objectContaining({ type: "object" }),
        TestItem: expect.objectContaining({ type: "object" })
      });
    });

    it("leaves out the named schemas only a hidden route refers to", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildNamedSchemaHandler()], { scope: "console" });

      expect(docs.components?.schemas).not.toHaveProperty("TestHiddenResponse");
    });

    it("keeps the named schemas of hidden routes in the sdk document", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildNamedSchemaHandler()], { scope: "console", includeHidden: true });

      expect(Object.keys(docs.components?.schemas ?? {}).sort()).toEqual(["TestHiddenResponse", "TestItem", "TestVisibleResponse"]);
    });
  });

  describe("organization context headers", () => {
    const ORGANIZATION_CONTEXT_PARAMETER_REFS = [{ $ref: "#/components/parameters/OrganizationIdHeader" }, { $ref: "#/components/parameters/ProjectIdHeader" }];

    it("declares the organization and project headers as reusable header parameters", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildOrganizationContextHandler()], { scope: "console" });

      expect(docs.components?.parameters).toEqual({
        OrganizationIdHeader: expect.objectContaining({ name: "x-organization-id", in: "header", required: false }),
        ProjectIdHeader: expect.objectContaining({ name: "x-project-id", in: "header", required: false })
      });
    });

    it("describes the errors each header can answer with", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildOrganizationContextHandler()], { scope: "console" });

      expect(docs.components?.parameters).toEqual({
        OrganizationIdHeader: expect.objectContaining({ description: expect.stringMatching(/organization_forbidden.*organization_mismatch/) }),
        ProjectIdHeader: expect.objectContaining({ description: expect.stringContaining("project_forbidden") })
      });
    });

    it("lists both headers after its own parameters on a route that authenticates the caller", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildOrganizationContextHandler()], { scope: "console" });

      expect(docs.paths["/v1/test-signed-in/{id}"].get?.parameters).toEqual([
        expect.objectContaining({ name: "id", in: "path" }),
        ...ORGANIZATION_CONTEXT_PARAMETER_REFS
      ]);
    });

    it("lists only the headers on a route that authenticates the caller and declares no parameters", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildOrganizationContextHandler()], { scope: "console" });

      expect(docs.paths["/v1/test-signed-in"].get?.parameters).toEqual(ORGANIZATION_CONTEXT_PARAMETER_REFS);
    });

    it("leaves them off a public route", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildOrganizationContextHandler()], { scope: "console" });

      expect(docs.paths["/v1/test-public"].get?.parameters).toBeUndefined();
    });

    it("lists them on a public route whose answer depends on the caller's organization", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildOrganizationContextHandler()], { scope: "console" });

      expect(docs.paths["/v1/test-organization-aware/{id}"].get?.parameters).toEqual([
        expect.objectContaining({ name: "id", in: "path" }),
        ...ORGANIZATION_CONTEXT_PARAMETER_REFS
      ]);
    });

    it("recognizes such a route by its method and path when it declares no operationId", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildOrganizationContextHandler()], { scope: "console" });

      expect(docs.paths["/v1/test-organization-aware"].post?.parameters).toEqual(ORGANIZATION_CONTEXT_PARAMETER_REFS);
    });

    it("lists them once per operation however many documents are generated", async () => {
      const { service } = setup({});
      const handler = buildOrganizationContextHandler();

      await service.generateDocs([handler], { scope: "console" });
      const docs = await service.generateDocs([handler], { scope: "console", includeHidden: true });

      expect(docs.paths["/v1/test-signed-in/{id}"].get?.parameters).toHaveLength(3);
    });

    it("lists them on the merged notifications routes, which are proxied for signed-in callers only", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "notif-spec-"));
      const tmpFile = path.join(tmpDir, "swagger.json");
      await fs.writeFile(
        tmpFile,
        JSON.stringify({
          openapi: "3.0.0",
          info: { title: "Notif", version: "1.0.0" },
          paths: {
            "/v1/alerts": {
              get: {
                operationId: "listAlerts",
                tags: ["v1"],
                parameters: [{ name: "Authorization", in: "header", required: true }],
                responses: { "200": { description: "ok" } }
              }
            }
          },
          components: { schemas: {} }
        }),
        "utf8"
      );

      try {
        const { service } = setup({ notificationsSwaggerPath: tmpFile });

        const docs = await service.generateDocs([], { scope: "full", source: "file" });

        expect(docs.paths["/v1/alerts"].get?.parameters).toEqual([
          { name: "Authorization", in: "header", required: true },
          ...ORGANIZATION_CONTEXT_PARAMETER_REFS
        ]);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    function buildOrganizationContextHandler() {
      const signedInRoute = createRoute({
        method: "get",
        path: "/v1/test-signed-in/{id}",
        operationId: "getTestSignedIn",
        summary: "Route that authenticates the caller",
        tags: ["Test"],
        security: SECURITY_BEARER_OR_API_KEY,
        request: { params: z.object({ id: z.string() }) },
        responses: { 200: { description: "OK" } }
      });
      const signedInRouteWithoutParameters = createRoute({
        method: "get",
        path: "/v1/test-signed-in",
        operationId: "listTestSignedIn",
        summary: "Route that authenticates the caller and takes no parameters",
        tags: ["Test"],
        security: SECURITY_BEARER_OR_API_KEY,
        responses: { 200: { description: "OK" } }
      });
      const publicRoute = createRoute({
        method: "get",
        path: "/v1/test-public",
        operationId: "listTestPublic",
        summary: "Public route",
        tags: ["Test"],
        security: SECURITY_NONE,
        responses: { 200: { description: "OK" } }
      });
      const organizationAwarePublicRoute = createRoute({
        method: "get",
        path: "/v1/test-organization-aware/{id}",
        operationId: "getTestOrganizationAware",
        summary: "Public route that answers a signed-in caller from its organization",
        tags: ["Test"],
        security: SECURITY_NONE,
        readsOrganizationContext: true,
        request: { params: z.object({ id: z.string() }) },
        responses: { 200: { description: "OK" } }
      });
      const organizationAwarePublicRouteWithoutOperationId = createRoute({
        method: "post",
        path: "/v1/test-organization-aware",
        summary: "Public route without an operationId that answers a signed-in caller from its organization",
        tags: ["Test"],
        security: SECURITY_NONE,
        readsOrganizationContext: true,
        responses: { 200: { description: "OK" } }
      });
      const handler = new OpenApiHonoHandler();
      handler.openapi(signedInRoute, c => c.body(null, 200));
      handler.openapi(signedInRouteWithoutParameters, c => c.body(null, 200));
      handler.openapi(publicRoute, c => c.body(null, 200));
      handler.openapi(organizationAwarePublicRoute, c => c.body(null, 200));
      handler.openapi(organizationAwarePublicRouteWithoutOperationId, c => c.body(null, 200));
      return handler;
    }
  });

  // Routes are built here rather than at module scope so createRoute's HIDDEN_ROUTES
  // side effect happens per-test, not as an import-time global mutation.
  describe("undocumented request fields", () => {
    it("omits a declared field from the document callers read", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildUndocumentedFieldHandler()], { scope: "full", source: "file" });

      expect(documentedFieldsOf(docs)).toEqual(["published"]);
    });

    it("keeps undocumented request fields in the document generated with hidden routes", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildUndocumentedFieldHandler()], { scope: "full", source: "file", includeHidden: true });

      expect(documentedFieldsOf(docs)).toEqual(["published", "withheld"]);
      expect(requiredFieldsOf(docs)).toEqual(["published", "withheld"]);
    });

    it("drops it from the required list rather than requiring a field it does not describe", async () => {
      const { service } = setup({});

      const docs = await service.generateDocs([buildUndocumentedFieldHandler()], { scope: "full", source: "file" });

      expect(requiredFieldsOf(docs)).toEqual(["published"]);
    });
  });

  function documentedFieldsOf(docs: Awaited<ReturnType<OpenApiDocsService["generateDocs"]>>) {
    return Object.keys(dataSchemaOf(docs).properties as Record<string, unknown>);
  }

  function requiredFieldsOf(docs: Awaited<ReturnType<OpenApiDocsService["generateDocs"]>>) {
    return (dataSchemaOf(docs) as { required?: string[] }).required;
  }

  function dataSchemaOf(docs: Awaited<ReturnType<OpenApiDocsService["generateDocs"]>>) {
    const post = docs.paths["/v1/test-undocumented-field"].post as unknown as {
      requestBody: { content: Record<string, { schema: { properties: { data: { properties: Record<string, unknown>; required?: string[] } } } }> };
    };

    return post.requestBody.content["application/json"].schema.properties.data;
  }

  function buildUndocumentedFieldHandler() {
    const route = createRoute({
      method: "post",
      path: "/v1/test-undocumented-field",
      operationId: "createTestUndocumentedField",
      summary: "Route with an accepted but unpublished field",
      tags: ["Test"],
      security: SECURITY_NONE,
      undocumentedRequestFields: ["withheld"],
      request: {
        body: { content: { "application/json": { schema: z.object({ data: z.object({ published: z.string(), withheld: z.string() }) }) } } }
      },
      responses: { 200: { description: "OK" } }
    });

    const handler = new OpenApiHonoHandler();
    handler.openapi(route, c => c.json({}, 200));

    return handler;
  }

  function buildSharedPathHandlers() {
    const listRoute = createRoute({
      method: "get",
      path: "/v1/test-shared-path",
      operationId: "listTestSharedPath",
      summary: "Route sharing its path with another handler",
      tags: ["Test"],
      security: SECURITY_NONE,
      responses: { 200: { description: "OK" } }
    });
    const createTestRoute = createRoute({
      method: "post",
      path: "/v1/test-shared-path",
      operationId: "createTestSharedPath",
      summary: "Route sharing its path with another handler",
      tags: ["Test"],
      security: SECURITY_NONE,
      responses: { 200: { description: "OK" } }
    });

    const listHandler = new OpenApiHonoHandler();
    listHandler.openapi(listRoute, c => c.body(null, 200));
    const createHandler = new OpenApiHonoHandler();
    createHandler.openapi(createTestRoute, c => c.body(null, 200));

    return [listHandler, createHandler];
  }

  function buildNamedSchemaHandler() {
    const TestItemSchema = openApiZ.object({ name: openApiZ.string() }).openapi("TestItem");
    const visibleRoute = createRoute({
      method: "get",
      path: "/v1/test-named-visible",
      operationId: "listTestNamedVisible",
      summary: "Visible route answering a named schema",
      tags: ["Test"],
      security: SECURITY_NONE,
      responses: {
        200: {
          description: "OK",
          content: { "application/json": { schema: openApiZ.object({ data: openApiZ.array(TestItemSchema) }).openapi("TestVisibleResponse") } }
        }
      }
    });
    const hiddenRoute = createRoute({
      method: "get",
      path: "/v1/test-named-hidden",
      operationId: "listTestNamedHidden",
      summary: "Hidden route answering a named schema",
      tags: ["Test"],
      security: SECURITY_NONE,
      hiddenInOpenApiDocs: true,
      responses: {
        200: { description: "OK", content: { "application/json": { schema: openApiZ.object({ count: openApiZ.number() }).openapi("TestHiddenResponse") } } }
      }
    });

    const handler = new OpenApiHonoHandler();
    handler.openapi(visibleRoute, c => c.json({ data: [] }, 200));
    handler.openapi(hiddenRoute, c => c.json({ count: 0 }, 200));

    return handler;
  }

  function buildHandler() {
    const visibleRoute = createRoute({
      method: "get",
      path: "/v1/test-visible",
      operationId: "listTestVisible",
      summary: "Visible test route",
      tags: ["Test"],
      security: SECURITY_NONE,
      responses: { 200: { description: "OK" } }
    });

    const hiddenRoute = createRoute({
      method: "get",
      path: "/v1/test-hidden",
      operationId: "listTestHidden",
      summary: "Hidden test route",
      tags: ["Test"],
      security: SECURITY_NONE,
      hiddenInOpenApiDocs: true,
      responses: { 200: { description: "OK" } }
    });

    const handler = new OpenApiHonoHandler();
    handler.openapi(visibleRoute, c => c.body(null, 200));
    handler.openapi(hiddenRoute, c => c.body(null, 200));
    return handler;
  }

  function setup(input: { notificationsSwaggerPath?: string }) {
    const service = new OpenApiDocsService(
      mock<CoreConfig>({ SERVER_ORIGIN: "https://api.test" }),
      mock<NotificationsConfig>({ NOTIFICATIONS_API_BASE_URL: "https://notif.test", NOTIFICATIONS_SWAGGER_PATH: input.notificationsSwaggerPath ?? "" })
    );
    return { service };
  }
});
