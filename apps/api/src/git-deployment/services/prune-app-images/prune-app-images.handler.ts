import { singleton } from "tsyringe";

import type { JobHandler, JobPayload, JobPermissions } from "@src/core";
import { AppImagePruneService } from "@src/git-deployment/services/app-image-prune/app-image-prune.service";
import { PruneAppImages } from "./prune-app-images.job";

@singleton()
export class PruneAppImagesHandler implements JobHandler<PruneAppImages> {
  public readonly accepts = PruneAppImages;

  /** With the per-App singletonKey, keeps one prune queued and one running per App however many builds end at once. */
  public readonly policy = "stately";

  constructor(private readonly appImagePruneService: AppImagePruneService) {}

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle({ appId }: JobPayload<PruneAppImages>): Promise<void> {
    await this.appImagePruneService.prune(appId);
  }
}
