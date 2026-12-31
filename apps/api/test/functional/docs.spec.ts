import nock from "nock";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { OpenAPIObject } from "openapi3-ts/oas30";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OpenApiDocsService } from "@src/core/services/openapi-docs/openapi-docs.service";
import { NOTIFICATIONS_CONFIG } from "@src/notifications/providers/notifications-config.provider";
import { app } from "@src/rest-app";
import { openApiHonoHandlers } from "@src/routers/open-api-handlers";

const BLOCKCHAIN_WORDING = /\b(blockchain|on[- ]?chain|the chain|broadcast\w*)\b/i;
const NOTIFICATIONS_SWAGGER_PATH = fileURLToPath(new URL("../../../notifications/swagger/swagger.json", import.meta.url));
const WITHHELD_ROUTES = [
  "GET /v1/billing-details",
  "PUT /v1/billing-details",
  "GET /v1/reservations",
  "GET /v1/reservations/invoices",
  "POST /v1/stripe-webhook",
  "GET /v1/stripe/first-purchase-bonus",
  "POST /v1/stripe/coupons/apply",
  "GET /v1/stripe/prices",
  "POST /v1/stripe/payment-methods/setup",
  "GET /v1/stripe/payment-methods",
  "GET /v1/stripe/payment-methods/default",
  "GET /v1/stripe/payment-methods/refusals",
  "POST /v1/stripe/payment-methods/default",
  "POST /v1/stripe/payment-methods/validate",
  "DELETE /v1/stripe/payment-methods/{paymentMethodId}",
  "GET /v1/stripe/transactions",
  "POST /v1/stripe/transactions/confirm",
  "GET /v1/stripe/transactions/export",
  "POST /v1/stripe/transactions/{id}/invoice",
  "POST /v1/app-builds/{buildId}/logs",
  "POST /v1/app-builds/{buildId}/result",
  "POST /v1/github/webhooks",
  "GET /v1/registry/token"
];
const WITHHELD_FEEDBACK_ROUTES = [
  "POST /v1/feedback",
  "GET /v1/feedback/outcome-prompts/{dseq}",
  "GET /v1/assistant/consent",
  "PUT /v1/assistant/consent",
  "DELETE /v1/assistant/conversations",
  "POST /v1/assistant/conversations",
  "POST /v1/assistant/conversations/{id}/messages",
  "POST /v1/assistant/conversations/{id}/client-tool-results",
  "POST /v1/assistant/conversations/{id}/end",
  "POST /v1/assistant/conversations/{id}/action-results",
  "PUT /v1/assistant/conversations/{id}/turns/{turnId}/rating",
  "POST /v1/assistant/conversations/{id}/problem-reports"
];
const UNRELEASED_TEMPLATE_MARKETPLACE_ROUTES = [
  "DELETE /v1/user-templates/{id}",
  "GET /v1/community-templates",
  "GET /v1/template-publishers/current",
  "GET /v1/template-publishers/{handle}",
  "GET /v1/user-templates",
  "GET /v1/user-templates/{id}",
  "GET /v1/user-templates/{id}/insights",
  "GET /v1/user-templates/{id}/publish-readiness",
  "GET /v1/user-templates/{id}/versions",
  "GET /v1/user-templates/{id}/versions/{version}",
  "PATCH /v1/template-publishers/current",
  "PATCH /v1/user-templates/{id}",
  "POST /v1/user-templates",
  "POST /v1/user-templates/{id}/publish",
  "POST /v1/user-templates/{id}/reports",
  "POST /v1/user-templates/{id}/versions",
  "POST /v1/user-templates/{id}/views"
];

const UNRELEASED_DEPLOYMENT_FAILOVER_ROUTES = [
  "DELETE /v1/cloudflare-connection",
  "GET /v1/cloudflare-connection",
  "GET /v1/cloudflare-connection/domains",
  "GET /v1/deployments/{dseq}/failover",
  "GET /v1/deployments/{dseq}/failover/moves",
  "POST /v1/cloudflare-connection/authorization",
  "POST /v1/deployments/{dseq}/failover/moves",
  "PUT /v1/cloudflare-connection",
  "PUT /v1/cloudflare-connection/authorization",
  "PUT /v1/cloudflare-connection/domains",
  "PUT /v1/deployments/{dseq}/failover"
];

const UNRELEASED_GPU_WAITLIST_ROUTES = ["DELETE /v1/gpu-waitlist/{id}", "GET /v1/gpu-waitlist", "POST /v1/gpu-waitlist", "POST /v1/gpu-waitlist/{id}/keep"];

const UNRELEASED_GIT_DEPLOYMENT_ROUTES = [
  "DELETE /v1/apps/{id}",
  "GET /v1/apps",
  "GET /v1/apps/{id}",
  "GET /v1/apps/{id}/builds",
  "GET /v1/apps/{id}/builds/{buildId}",
  "GET /v1/github/installations",
  "GET /v1/github/installations/{id}/repositories",
  "POST /v1/app-repositories/preview",
  "POST /v1/apps",
  "POST /v1/apps/{id}/builds",
  "POST /v1/apps/{id}/builds/{buildId}/rollback",
  "POST /v1/github/authorizations",
  "POST /v1/github/authorize-urls",
  "POST /v1/github/install-urls",
  "POST /v1/github/installations"
];

describe("API Docs", () => {
  afterEach(() => {
    nock.cleanAll();
  });

  describe("GET /v1/doc", () => {
    it(`returns docs with all routes expected`, async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2025-07-03T12:00:00.000Z"));

      const response = await app.request(`/v1/doc?scope=console`);
      const data = await response.json();
      vi.useRealTimers();

      expect(response.status).toBe(200);
      expect(data).toMatchSnapshot();
    });

    it("publishes every route but the withheld billing and machine callback ones and the unreleased feedback, template marketplace, GPU waitlist, git deployment and deployment failover ones, the team and project routes included", async () => {
      const response = await app.request(`/v1/doc?scope=console`);
      const publishedRoutes = listRoutes((await response.json()) as OpenAPIObject);
      const everyRoute = listRoutes(
        await container.resolve(OpenApiDocsService).generateDocs(openApiHonoHandlers, { scope: "console", source: "http", includeHidden: true })
      );

      expect(everyRoute.filter(route => !publishedRoutes.includes(route)).sort()).toEqual(
        [
          ...WITHHELD_ROUTES,
          ...WITHHELD_FEEDBACK_ROUTES,
          ...UNRELEASED_TEMPLATE_MARKETPLACE_ROUTES,
          ...UNRELEASED_GPU_WAITLIST_ROUTES,
          ...UNRELEASED_GIT_DEPLOYMENT_ROUTES,
          ...UNRELEASED_DEPLOYMENT_FAILOVER_ROUTES
        ].sort()
      );
    });

    it("describes routes without blockchain wording, the merged notifications routes included", async () => {
      await serveNotificationsSwagger();

      const response = await app.request(`/v1/doc`);
      const docs = (await response.json()) as { paths: Record<string, unknown> };

      expect(Object.keys(docs.paths)).toContain("/v1/alerts");
      expect([...new Set(collectSummariesAndDescriptions(docs).filter(text => BLOCKCHAIN_WORDING.test(text)))]).toEqual([]);
    });
  });

  function listRoutes(docs: OpenAPIObject): string[] {
    return Object.entries(docs.paths).flatMap(([path, pathItem]) => Object.keys(pathItem ?? {}).map(method => `${method.toUpperCase()} ${path}`));
  }

  async function serveNotificationsSwagger() {
    const notificationsApiBaseUrl = container.resolve(NOTIFICATIONS_CONFIG).NOTIFICATIONS_API_BASE_URL as string;

    nock(notificationsApiBaseUrl)
      .get("/api-json")
      .reply(200, JSON.parse(await readFile(NOTIFICATIONS_SWAGGER_PATH, "utf8")));
  }

  function collectSummariesAndDescriptions(node: unknown): string[] {
    if (Array.isArray(node)) return node.flatMap(collectSummariesAndDescriptions);
    if (!node || typeof node !== "object") return [];

    return Object.entries(node).flatMap(([key, value]) =>
      (key === "summary" || key === "description") && typeof value === "string" ? [value] : collectSummariesAndDescriptions(value)
    );
  }
});
