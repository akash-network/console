import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { TxService } from "@src/core/services/tx/tx.service";
import { envSchema } from "@src/git-deployment/config/env.config";
import type { AppBuildStatus } from "@src/git-deployment/model-schemas";
import type { AppOutput, AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import type { AppBuildRepository, ImageHoldingBuild } from "@src/git-deployment/repositories/app-build/app-build.repository";
import type { ImageRegistryService, ManifestDeletion } from "@src/git-deployment/services/image-registry/image-registry.service";
import { AppImagePruneService } from "./app-image-prune.service";

import { createApp } from "@test/seeders/git-deployment.seeder";

const APP_ID = "8d0c8f61-2f43-4a8e-9a35-1b8a0e0c1d11";

describe(AppImagePruneService.name, () => {
  describe("prune", () => {
    it("keeps the images of production and of the newest ready builds, and releases older ones", async () => {
      const production = holder({ id: "production", status: "ready", digest: digestOf("1") });
      const newest = holder({ id: "newest", status: "ready", digest: digestOf("2") });
      const second = holder({ id: "second", status: "ready", digest: digestOf("3") });
      const oldest = holder({ id: "oldest", status: "ready", digest: digestOf("4") });
      const { service, appBuildRepository, imageRegistryService } = setup({
        retainedImages: 2,
        app: createApp({ id: APP_ID, productionBuildId: production.id }),
        builds: [newest, second, oldest, production]
      });

      await service.prune(APP_ID);

      expect(appBuildRepository.clearImages).toHaveBeenCalledWith(["oldest"]);
      expect(deletedDigestsOf(imageRegistryService)).toEqual([digestOf("4")]);
    });

    it("keeps no more ready builds than configured, and skips ready builds without an image", async () => {
      const builds = [
        holder({ id: "imageless", status: "ready", digest: undefined }),
        holder({ id: "first", status: "ready", digest: digestOf("1") }),
        holder({ id: "second", status: "ready", digest: digestOf("2") })
      ];
      const { service, appBuildRepository } = setup({ retainedImages: 1, builds });

      await service.prune(APP_ID);

      expect(appBuildRepository.clearImages).toHaveBeenCalledWith(["second"]);
    });

    it("releases the image of a build that failed after it pushed, unless a kept build runs the same image", async () => {
      const ready = holder({ id: "ready", status: "ready", digest: digestOf("1") });
      const failedOnSameImage = holder({ id: "failed-same", status: "failed", digest: digestOf("1") });
      const failed = holder({ id: "failed", status: "failed", digest: digestOf("2") });
      const cancelled = holder({ id: "cancelled", status: "cancelled", digest: digestOf("3") });
      const { service, appBuildRepository, imageRegistryService } = setup({ builds: [ready, failedOnSameImage, failed, cancelled] });

      await service.prune(APP_ID);

      expect(appBuildRepository.clearImages).toHaveBeenCalledWith(["failed", "cancelled"]);
      expect(deletedDigestsOf(imageRegistryService)).toEqual([digestOf("2"), digestOf("3")]);
    });

    it.each<AppBuildStatus>(["queued", "building", "deploying"])("keeps the image and the own tag of a %s build", async status => {
      const unfinished = holder({ id: "unfinished", status, digest: digestOf("1") });
      const { service, appBuildRepository, imageRegistryService } = setup({
        builds: [unfinished],
        tags: { unfinished: digestOf("2"), side: digestOf("3") }
      });

      await service.prune(APP_ID);

      expect(appBuildRepository.clearImages).toHaveBeenCalledWith([]);
      expect(deletedDigestsOf(imageRegistryService)).toEqual([digestOf("3")]);
    });

    it("deletes a tag that names no kept build, but never a digest a kept build runs", async () => {
      const ready = holder({ id: "ready", status: "ready", digest: digestOf("1") });
      const { service, imageRegistryService } = setup({
        builds: [ready],
        tags: { ready: digestOf("1"), latest: digestOf("1"), side: digestOf("5"), other: digestOf("6") }
      });

      await service.prune(APP_ID);

      expect(deletedDigestsOf(imageRegistryService)).toEqual([digestOf("5"), digestOf("6")]);
    });

    it("leaves out a tag the registry no longer resolves", async () => {
      const { service, imageRegistryService } = setup({ builds: [], tags: { gone: undefined, side: digestOf("5") } });

      await service.prune(APP_ID);

      expect(imageRegistryService.findManifestDigest.mock.calls).toEqual([
        [APP_ID, "gone"],
        [APP_ID, "side"]
      ]);
      expect(deletedDigestsOf(imageRegistryService)).toEqual([digestOf("5")]);
    });

    it("deletes a digest a tag and a released build share only once", async () => {
      const failed = holder({ id: "failed", status: "failed", digest: digestOf("7") });
      const { service, imageRegistryService } = setup({ builds: [failed], tags: { failed: digestOf("7") } });

      await service.prune(APP_ID);

      expect(deletedDigestsOf(imageRegistryService)).toEqual([digestOf("7")]);
    });

    it("leaves a build whose image names no digest alone", async () => {
      const { service, appBuildRepository, imageRegistryService } = setup({
        builds: [{ ...holder({ id: "by-tag", status: "failed", digest: undefined }), image: `registry.example.com/apps/${APP_ID}:by-tag` }]
      });

      await service.prune(APP_ID);

      expect(appBuildRepository.clearImages).toHaveBeenCalledWith([]);
      expect(imageRegistryService.deleteManifest).not.toHaveBeenCalled();
    });

    it("deletes everything tagged in the repository of an App that no longer exists, reading no build", async () => {
      const { service, appBuildRepository, imageRegistryService } = setup({ app: undefined, tags: { a: digestOf("1"), b: digestOf("2") } });

      await service.prune(APP_ID);

      expect(appBuildRepository.findImageHoldersNewestFirstByAppId).not.toHaveBeenCalled();
      expect(appBuildRepository.clearImages).not.toHaveBeenCalled();
      expect(deletedDigestsOf(imageRegistryService)).toEqual([digestOf("1"), digestOf("2")]);
    });

    it("lists the registry before it locks the App, and releases images under that lock", async () => {
      const { service, imageRegistryService, unscopedAppRepository, appBuildRepository, txService } = setup({
        builds: [holder({ id: "failed", status: "failed", digest: digestOf("1") })]
      });

      await service.prune(APP_ID);

      expect(unscopedAppRepository.lockById).toHaveBeenCalledWith(APP_ID);
      expect(appBuildRepository.findImageHoldersNewestFirstByAppId).toHaveBeenCalledWith(APP_ID);
      expect(imageRegistryService.listTags.mock.invocationCallOrder[0]).toBeLessThan(txService.transaction.mock.invocationCallOrder[0]);
      expect(unscopedAppRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(appBuildRepository.clearImages.mock.invocationCallOrder[0]);
      expect(appBuildRepository.clearImages.mock.invocationCallOrder[0]).toBeLessThan(imageRegistryService.deleteManifest.mock.invocationCallOrder[0]);
    });

    it("stops at the first refusal of a registry that keeps deletion turned off, and warns once", async () => {
      const { service, imageRegistryService, logger } = setup({
        builds: [],
        tags: { a: digestOf("1"), b: digestOf("2") },
        deletions: { [digestOf("1")]: "unsupported" }
      });

      await service.prune(APP_ID);

      expect(deletedDigestsOf(imageRegistryService)).toEqual([digestOf("1")]);
      expect(logger.warn.mock.calls).toEqual([[{ event: "APP_IMAGE_DELETION_DISABLED", appId: APP_ID, digest: digestOf("1") }]]);
    });

    it("goes on past a manifest already gone and counts only what it deleted", async () => {
      const { service, imageRegistryService, logger } = setup({
        builds: [holder({ id: "ready", status: "ready", digest: digestOf("9") }), holder({ id: "failed", status: "failed", digest: digestOf("3") })],
        tags: { a: digestOf("1"), b: digestOf("2") },
        deletions: { [digestOf("1")]: "gone" }
      });

      await service.prune(APP_ID);

      expect(deletedDigestsOf(imageRegistryService)).toEqual([digestOf("1"), digestOf("2"), digestOf("3")]);
      expect(logger.info).toHaveBeenCalledWith({ event: "APP_IMAGES_PRUNED", appId: APP_ID, retained: 1, deleted: 2, releasedBuilds: 1 });
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  function setup(input: {
    app?: AppOutput;
    builds?: ImageHoldingBuild[];
    tags?: Record<string, string | undefined>;
    deletions?: Record<string, ManifestDeletion>;
    retainedImages?: number;
  }) {
    const appRepository = mock<AppRepository>();
    const unscopedAppRepository = mock<AppRepository>();
    appRepository.unscoped.calledWith("git-deployment-builds").mockReturnValue(unscopedAppRepository);
    unscopedAppRepository.lockById.mockResolvedValue("app" in input ? input.app : createApp({ id: APP_ID }));
    const appBuildRepository = mock<AppBuildRepository>();
    appBuildRepository.findImageHoldersNewestFirstByAppId.mockResolvedValue(input.builds ?? []);
    const imageRegistryService = mock<ImageRegistryService>();
    imageRegistryService.listTags.mockResolvedValue(Object.keys(input.tags ?? {}));
    imageRegistryService.findManifestDigest.mockImplementation(async (_appId, tag) => input.tags?.[tag]);
    imageRegistryService.deleteManifest.mockImplementation(async (_appId, digest) => input.deletions?.[digest] ?? "deleted");
    const txService = mock<TxService>({ transaction: vi.fn(async callback => await callback()) });
    const config = envSchema.parse({ GIT_DEPLOYMENTS_RETAINED_IMAGES: input.retainedImages?.toString() });
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new AppImagePruneService(appRepository, appBuildRepository, imageRegistryService, txService, config, () => logger);

    return { service, appRepository, unscopedAppRepository, appBuildRepository, imageRegistryService, txService, logger };
  }

  function holder({ id, status, digest }: { id: string; status: AppBuildStatus; digest: string | undefined }): ImageHoldingBuild {
    return { id, status, image: digest ? `registry.example.com/apps/${APP_ID}@${digest}` : null, createdAt: new Date() };
  }

  function deletedDigestsOf(imageRegistryService: ReturnType<typeof setup>["imageRegistryService"]) {
    return imageRegistryService.deleteManifest.mock.calls.map(([, digest]) => digest);
  }
});

function digestOf(seed: string) {
  return `sha256:${seed.repeat(64)}`;
}
