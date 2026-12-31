import { singleton } from "tsyringe";

import type { JobHandler, JobPayload, JobPermissions } from "@src/core";
import { AppBuildService } from "@src/git-deployment/services/app-build/app-build.service";
import { AdvanceAppBuild } from "./advance-app-build.job";

@singleton()
export class AdvanceAppBuildHandler implements JobHandler<AdvanceAppBuild> {
  public readonly accepts = AdvanceAppBuild;

  constructor(private readonly appBuildService: AppBuildService) {}

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle({ buildId, step, deadline, buildRef }: JobPayload<AdvanceAppBuild>): Promise<void> {
    if (step === "start") return await this.appBuildService.start(buildId);
    if (step === "check") return await this.appBuildService.check(buildId);
    if (step === "deploy") return await this.appBuildService.deploy(buildId);
    if (step === "expire") return await this.appBuildService.expire(buildId);
    if (step === "stop") return await this.appBuildService.stop(buildId, buildRef);

    await this.appBuildService.watch(buildId, deadline);
  }
}
