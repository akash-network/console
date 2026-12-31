import { dropCallerLogIdentity } from "@akashnetwork/instrumentation";
import { HttpLoggerInterceptor } from "@akashnetwork/logging/hono";
import { createOtelLogger } from "@akashnetwork/logging/otel";
import { otel } from "@hono/otel";
import { swaggerUI } from "@hono/swagger-ui";
import { Hono } from "hono";
import { cors } from "hono/cors";
import assert from "http-assert";
import { container } from "tsyringe";

import { AuthInterceptor } from "./auth/services/auth.interceptor";
import { cacheRegistry } from "./caching/cache-registry";
import { HonoErrorHandlerService } from "./core/services/hono-error-handler/hono-error-handler.service";
import { OpenApiDocsService } from "./core/services/openapi-docs/openapi-docs.service";
import { RefusalBackoffInterceptor } from "./core/services/refusal-backoff-interceptor/refusal-backoff.interceptor";
import { RequestContextInterceptor } from "./core/services/request-context-interceptor/request-context.interceptor";
import { startServer } from "./core/services/start-server/start-server";
import type { AppEnv } from "./core/types/app-context";
import { explorerReadsRouter } from "./explorer/routes/explorer-reads/explorer-reads.router";
import { CONSOLE_API } from "./feedback/providers/console-api.provider";
import { healthzRouter } from "./healthz/routes/healthz.router";
import { clientInfoMiddleware } from "./middlewares/clientInfoMiddleware";
import { requirePrivateToken } from "./middlewares/privateMiddleware";
import { redactSpanUrlCredentials } from "./middlewares/redact-span-url/redact-span-url.middleware";
import { notificationsApiProxy } from "./notifications/routes/proxy/proxy.route";
import { apiRouter } from "./routers/apiRouter";
import { dashboardRouter } from "./routers/dashboardRouter";
import { deploymentRouter } from "./routers/deploymentApiRouter";
import { internalRouter } from "./routers/internalRouter";
import { legacyRouter } from "./routers/legacyRouter";
import { openApiHonoHandlers } from "./routers/open-api-handlers";
import { web3IndexRouter } from "./routers/web3indexRouter";
import { bytesToHumanReadableSize } from "./utils/files";
import { connectUsingSequelize } from "./chain";
import { CORE_CONFIG, migratePG } from "./core";

const appHono = new Hono<AppEnv>();
appHono.use("*", otel());
appHono.use(dropCallerLogIdentity);
appHono.use("*", redactSpanUrlCredentials);
appHono.use(
  "/*",
  cors({
    allowMethods: ["GET", "HEAD", "PUT", "POST", "DELETE", "PATCH", "OPTIONS"],
    origin: origin => {
      const origins = container.resolve(CORE_CONFIG).CORS_WEBSITE_URLS?.split(",") || [];
      return origins.includes(origin) ? origin : null;
    },
    credentials: true,
    exposeHeaders: ["cf-mitigated"]
  })
);

appHono.use(container.resolve(HttpLoggerInterceptor).intercept());
appHono.use(clientInfoMiddleware);
appHono.use(container.resolve(RequestContextInterceptor).intercept());
appHono.use(container.resolve(AuthInterceptor).intercept());
appHono.use(container.resolve(RefusalBackoffInterceptor).intercept());

appHono.route("/", legacyRouter);
appHono.route("/", apiRouter);
appHono.route("/web3-index", web3IndexRouter);
appHono.route("/dashboard", dashboardRouter);
appHono.route("/internal", internalRouter);
appHono.route("/deployments", deploymentRouter);

for (const handler of openApiHonoHandlers) {
  appHono.route("/", handler);
}

appHono.route("/", notificationsApiProxy);
appHono.route("/", explorerReadsRouter);

appHono.route("/", healthzRouter);

appHono.get("/status", c => {
  const version = process.env.APP_VERSION || "unknown";
  const memoryInBytes = process.memoryUsage();
  const memory = {
    rss: bytesToHumanReadableSize(memoryInBytes.rss),
    heapTotal: bytesToHumanReadableSize(memoryInBytes.heapTotal),
    heapUsed: bytesToHumanReadableSize(memoryInBytes.heapUsed),
    external: bytesToHumanReadableSize(memoryInBytes.external)
  };

  return c.json({ version, memory });
});

appHono.get("/status/caches", requirePrivateToken, c => {
  const caches = cacheRegistry.getStats().map(stats => ({
    name: stats.name,
    entries: stats.entryCount,
    maxEntries: stats.maxEntries,
    size: bytesToHumanReadableSize(stats.calculatedSizeBytes),
    maxSize: bytesToHumanReadableSize(stats.maxTotalBytes)
  }));

  return c.json({ caches });
});

appHono.get("/v1/doc", async c => {
  const scope = c.req.query("scope") || "full";
  assert(["full", "console"].includes(scope), 403, '"scope" query is invalid. Valid options: "full", "console"');
  return c.json(await container.resolve(OpenApiDocsService).generateDocs(openApiHonoHandlers, { scope, source: "http" }));
});
appHono.get("/v1/swagger", swaggerUI({ url: "/v1/doc" }));

appHono.onError(container.resolve(HonoErrorHandlerService).handle);

container.register(CONSOLE_API, {
  useValue: {
    fetch: async request => await appHono.fetch(request),
    publishedDocument: async () => await container.resolve(OpenApiDocsService).generateDocs(openApiHonoHandlers, { scope: "full", source: "http" })
  }
});

export { appHono as app, connectUsingSequelize as initDb };

export async function bootstrap(): Promise<void> {
  await startServer(appHono, createOtelLogger({ context: "APP" }), process, {
    port: container.resolve(CORE_CONFIG).PORT,
    beforeStart: migratePG
  });
}
