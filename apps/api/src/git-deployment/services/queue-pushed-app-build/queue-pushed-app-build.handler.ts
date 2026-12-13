import { singleton } from "tsyringe";

import type { JobHandler, JobPayload, JobPermissions } from "@src/core";
import { AppBuildService } from "@src/git-deployment/services/app-build/app-build.service";
import { QueuePushedAppBuild } from "./queue-pushed-app-build.job";

@singleton()
export class QueuePushedAppBuildHandler implements JobHandler<QueuePushedAppBuild> {
  public readonly accepts = QueuePushedAppBuild;

  constructor(private readonly appBuildService: AppBuildService) {}

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle(push: JobPayload<QueuePushedAppBuild>): Promise<void> {
    await this.appBuildService.queuePushed(push);
  }
}
