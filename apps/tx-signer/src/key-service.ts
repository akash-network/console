import "reflect-metadata";
import "@src/providers/app-config.provider";
import "@src/providers/logging.provider";

import { HttpLoggerInterceptor } from "@akashnetwork/logging/hono";
import { createOtelLogger } from "@akashnetwork/logging/otel";
import { otel } from "@hono/otel";
import { Hono } from "hono";
import { container } from "tsyringe";

import { keyRouter } from "@src/routes/key/key.router";
import { ApiKeyAuthInterceptor } from "@src/services/api-key-auth/api-key-auth.interceptor";
import { AppConfigService } from "@src/services/app-config/app-config.service";
import { DerivationSeedService } from "@src/services/derivation-seed/derivation-seed.service";
import { HonoErrorHandlerService } from "@src/services/hono-error-handler/hono-error-handler.service";
import { startServer } from "@src/services/start-server/start-server";
import type { AppEnv } from "@src/types/app-context";

export const keyServiceApp = new Hono<AppEnv>();
keyServiceApp.use("*", otel());
keyServiceApp.use(container.resolve(HttpLoggerInterceptor).intercept());
keyServiceApp.use("/v1/keys/*", container.resolve(ApiKeyAuthInterceptor).intercept());
keyServiceApp.get("/v1/healthz/:type", c => c.json({ data: { status: "ok" } }, 200));
keyServiceApp.route("/", keyRouter);
keyServiceApp.onError(container.resolve(HonoErrorHandlerService).handle);

/** Listens only once every seed is decrypted, so a key service that answers is one that can sign. */
export async function bootstrapKeyService(): Promise<void> {
  const config = container.resolve(AppConfigService);

  if (config.get("SIGNER_ROLE") !== "key-service") {
    throw new Error("The key service starts only with SIGNER_ROLE=key-service, so a signer's settings are never served as keys by mistake");
  }

  await container.resolve(DerivationSeedService).load();
  await startServer(keyServiceApp, createOtelLogger({ context: "KEY_SERVICE" }), process, { port: config.get("PORT") });
}
