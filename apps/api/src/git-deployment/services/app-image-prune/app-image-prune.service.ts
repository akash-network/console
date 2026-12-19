import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { TxService } from "@src/core/services/tx/tx.service";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";
import { type AppOutput, AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import { AppBuildRepository, type ImageHoldingBuild, UNFINISHED_BUILD_STATUSES } from "@src/git-deployment/repositories/app-build/app-build.repository";
import { ImageRegistryService } from "@src/git-deployment/services/image-registry/image-registry.service";

const IMAGE_DIGEST = /@(sha256:[a-f0-9]{64})$/;

type Release = { retained: Set<string>; releasedDigests: string[] };

/** Keeps in an App's registry repository only what production, its rollback targets and its unfinished builds need, and deletes everything else a build parked there. */
@singleton()
export class AppImagePruneService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly appRepository: AppRepository,
    private readonly appBuildRepository: AppBuildRepository,
    private readonly imageRegistryService: ImageRegistryService,
    private readonly txService: TxService,
    @InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: AppImagePruneService.name });
  }

  /** Lists the registry before reading the builds, so the tag of a build queued in between is not listed yet and cannot be deleted. */
  async prune(appId: string): Promise<void> {
    const taggedDigests = await this.#taggedDigestsOf(appId);
    const { retained, releasedDigests } = await this.txService.transaction(() => this.#releaseUnretainedImages(appId, taggedDigests));
    const unretained = new Set([...taggedDigests.values(), ...releasedDigests].filter(digest => !retained.has(digest)));
    const deleted = await this.#deleteManifests(appId, unretained);

    this.#logger.info({ event: "APP_IMAGES_PRUNED", appId, retained: retained.size, deleted, releasedBuilds: releasedDigests.length });
  }

  async #taggedDigestsOf(appId: string): Promise<Map<string, string>> {
    const taggedDigests = new Map<string, string>();

    for (const tag of await this.imageRegistryService.listTags(appId)) {
      const digest = await this.imageRegistryService.findManifestDigest(appId, tag);

      if (digest) taggedDigests.set(tag, digest);
    }

    return taggedDigests;
  }

  /** Holds the App's lock, so a rollback queued at the same time either keeps its target's image or finds it gone; an App already removed keeps nothing. */
  async #releaseUnretainedImages(appId: string, taggedDigests: Map<string, string>): Promise<Release> {
    const app = await this.appRepository.unscoped("git-deployment-builds").lockById(appId);

    if (!app) return { retained: new Set(), releasedDigests: [] };

    const builds = await this.appBuildRepository.findImageHoldersNewestFirstByAppId(appId);
    const retained = this.#retainedDigestsOf(app, builds, taggedDigests);
    const released = builds.flatMap(({ id, image }) => {
      const digest = digestOf(image);

      return digest && !retained.has(digest) ? [{ id, digest }] : [];
    });

    await this.appBuildRepository.clearImages(released.map(({ id }) => id));

    return { retained, releasedDigests: released.map(({ digest }) => digest) };
  }

  #retainedDigestsOf(app: AppOutput, builds: ImageHoldingBuild[], taggedDigests: Map<string, string>): Set<string> {
    const production = builds.filter(({ id }) => id === app.productionBuildId);
    const rollbackTargets = builds.filter(({ status, image }) => status === "ready" && image).slice(0, this.config.GIT_DEPLOYMENTS_RETAINED_IMAGES);
    const unfinished = builds.filter(({ status }) => UNFINISHED_BUILD_STATUSES.includes(status));

    const pinnedDigests = [...production, ...rollbackTargets, ...unfinished].map(({ image }) => digestOf(image));
    const pushedDigests = unfinished.map(({ id }) => taggedDigests.get(id));

    return new Set([...pinnedDigests, ...pushedDigests].filter(isDefined));
  }

  /** A registry that keeps deletion turned off refuses every manifest alike, so the first refusal ends the run. */
  async #deleteManifests(appId: string, digests: Set<string>): Promise<number> {
    let deleted = 0;

    for (const digest of digests) {
      const deletion = await this.imageRegistryService.deleteManifest(appId, digest);

      if (deletion === "unsupported") {
        this.#logger.warn({ event: "APP_IMAGE_DELETION_DISABLED", appId, digest });
        break;
      }

      if (deletion === "deleted") deleted++;
    }

    return deleted;
  }
}

function digestOf(image: string | null): string | undefined {
  return image?.match(IMAGE_DIGEST)?.[1];
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}
