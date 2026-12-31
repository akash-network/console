import type { InjectionToken } from "tsyringe";
import { container, inject, instancePerContainerCachingFactory } from "tsyringe";

import { RAW_APP_CONFIG } from "@src/core/providers/raw-app-config.provider";
import { type CloudflareConfig, envSchema } from "../config/env.config";

export const CLOUDFLARE_CONFIG = Symbol("CLOUDFLARE_CONFIG") as InjectionToken<CloudflareConfig>;
container.register(CLOUDFLARE_CONFIG, {
  useFactory: instancePerContainerCachingFactory(c => envSchema.parse(c.resolve(RAW_APP_CONFIG)))
});

export const InjectCloudflareConfig = () => inject(CLOUDFLARE_CONFIG);

export type { CloudflareConfig };
