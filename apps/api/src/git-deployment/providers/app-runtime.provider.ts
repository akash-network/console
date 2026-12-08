import type { InjectionToken } from "tsyringe";
import { container, inject, instancePerContainerCachingFactory } from "tsyringe";

import { AkashAppRuntimeService } from "../services/app-runtime/akash-app-runtime.service";
import type { AppRuntime } from "../services/app-runtime/app-runtime";
import { DockerAppRuntimeService } from "../services/app-runtime/docker-app-runtime.service";
import { GIT_DEPLOYMENT_CONFIG } from "./config.provider";

export const APP_RUNTIME = Symbol("APP_RUNTIME") as InjectionToken<AppRuntime>;
container.register(APP_RUNTIME, {
  useFactory: instancePerContainerCachingFactory(c =>
    c.resolve(GIT_DEPLOYMENT_CONFIG).GIT_DEPLOYMENTS_RUNTIME === "docker" ? c.resolve(DockerAppRuntimeService) : c.resolve(AkashAppRuntimeService)
  )
});

export const InjectAppRuntime = () => inject(APP_RUNTIME);
