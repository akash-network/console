import { dropCallerLogIdentity } from "@akashnetwork/instrumentation";
import { serve } from "@hono/node-server";
import { otel } from "@hono/otel";
import type { Hook } from "@hono/zod-openapi";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { Hono } from "hono";
import { cors } from "hono/cors";
import { RegExpRouter } from "hono/router/reg-exp-router";
import type http from "http";
import type { AddressInfo } from "net";

import type { AppConfigInput } from "./config/env.config";
import { getAppStatus, statusRoute } from "./routes/getAppStatus";
import { proxyProviderRequest, proxyRoute } from "./routes/proxyProviderRequest";
import { HonoErrorHandlerService } from "./services/HonoErrorHandlerService/HonoErrorHandlerService";
import { WebsocketServer } from "./services/WebsocketServer";
import type { AppEnv } from "./types/AppContext";
import { shutdownServer } from "./utils/shutdownServer";
import type { Container } from "./container";
import { createContainer } from "./container";

export function createApp(container: Container): Hono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>({ router: new RegExpRouter(), defaultHook: respondWithValidationIssues });

  const corsWhitelist = [
    "http://localhost:3001",
    "http://localhost:3000",
    "https://console.akash.network",
    "https://staging-console.akash.network",
    "https://akashconsole.vercel.app",
    "https://console-beta.akash.network"
  ];

  app.use("*", otel());
  app.use(dropCallerLogIdentity);
  app.use((c, next) => {
    c.set("container", container);
    return next();
  });
  app.use(container.httpLoggerInterceptor.intercept());
  app.use(
    "/*",
    cors({
      allowMethods: ["GET", "HEAD", "PUT", "POST", "DELETE", "PATCH", "OPTIONS"],
      origin: corsWhitelist,
      maxAge: 60
    })
  );
  app.openapi(statusRoute, getAppStatus);
  app.openapi(proxyRoute, proxyProviderRequest as any);
  app.onError(new HonoErrorHandlerService().handle);

  return app;
}

/** zod 4 errors serialize without their issues, so the 400 body lists them explicitly to keep the shape clients parse. */
const respondWithValidationIssues: Hook<unknown, AppEnv, string, unknown> = (result, c) => {
  if (!result.success) {
    return c.json({ success: false, error: { issues: result.error.issues, name: result.error.name } }, 400);
  }
};

export async function startAppServer(untrustedConfig: Record<string, unknown> | AppConfigInput): Promise<AppServer> {
  let appContainer: Container | undefined;
  try {
    const container = createContainer(untrustedConfig);
    appContainer = container;
    const app = createApp(container);
    const httpAppServer = serve({
      fetch: app.fetch,
      port: container.appConfig.PORT
    }) as http.Server;
    const wss = new WebsocketServer(
      httpAppServer,
      container.certificateValidator,
      container.providerHostVerifier,
      container.wsStats,
      container.wsLogger,
      container.networkLookup
    );
    wss.listen();
    let isClosingPromise: Promise<void> | undefined;

    return {
      host: `http://localhost:${(httpAppServer.address() as AddressInfo).port}`,
      container,
      close(reason: string) {
        if (!isClosingPromise) {
          container.appLogger?.info({ event: "APP_SERVER_SHUTDOWN_REQUESTED", reason });
          isClosingPromise = Promise.all([shutdownServer(wss), shutdownServer(httpAppServer)])
            .then(() => undefined)
            .catch(error => {
              container.appLogger?.error({ event: "APP_SERVER_SHUTDOWN_ERROR", error });
            });
        }
        return isClosingPromise;
      }
    };
  } catch (error) {
    appContainer?.appLogger?.error({ event: "APP_SERVER_START_ERROR", error });
    throw error;
  }
}

export interface AppServer {
  host: string;
  container: Container;
  close(reason: string): Promise<void>;
}
