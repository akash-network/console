import type { InjectionToken } from "tsyringe";
import { container, inject, instancePerContainerCachingFactory } from "tsyringe";

import { RAW_APP_CONFIG } from "@src/core/providers/raw-app-config.provider";
import { envSchema, type GitDeploymentConfig } from "../config/env.config";

export const GIT_DEPLOYMENT_CONFIG = Symbol("GIT_DEPLOYMENT_CONFIG") as InjectionToken<GitDeploymentConfig>;
container.register(GIT_DEPLOYMENT_CONFIG, {
  useFactory: instancePerContainerCachingFactory(c => envSchema.parse(c.resolve(RAW_APP_CONFIG)))
});

export const InjectGitDeploymentConfig = () => inject(GIT_DEPLOYMENT_CONFIG);

export type { GitDeploymentConfig };
