import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { TxService } from "@src/core/services/tx/tx.service";
import { InjectAppRuntime } from "@src/git-deployment/providers/app-runtime.provider";
import { type AppOutput, AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import { AppBuildRepository } from "@src/git-deployment/repositories/app-build/app-build.repository";
import type { AppRuntime } from "@src/git-deployment/services/app-runtime/app-runtime";
import { ImageRegistryService } from "@src/git-deployment/services/image-registry/image-registry.service";
import { RegistryTokenService } from "@src/git-deployment/services/registry-token/registry-token.service";

export type PullCredentialRotationOutcome = "rotated" | "not_running" | "release_in_progress" | "app_gone" | "failed";

export type PullCredentialRotationSummary = Record<PullCredentialRotationOutcome | "would_rotate", number>;

/** Moves Apps deployed before pull credentials existed off the shared credential, so it can be removed without breaking their next image pull. */
@singleton()
export class PullCredentialRotationService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly appRepository: AppRepository,
    private readonly appBuildRepository: AppBuildRepository,
    private readonly imageRegistryService: ImageRegistryService,
    private readonly registryTokenService: RegistryTokenService,
    private readonly txService: TxService,
    @InjectAppRuntime() private readonly runtime: AppRuntime,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: PullCredentialRotationService.name });
  }

  async rotateAll({ dryRun }: { dryRun: boolean }): Promise<PullCredentialRotationSummary> {
    if (!this.registryTokenService.isConfigured) throw new Error("The image registry does not use token auth yet, so there are no pull credentials to rotate to");

    const summary: PullCredentialRotationSummary = { rotated: 0, would_rotate: 0, not_running: 0, release_in_progress: 0, app_gone: 0, failed: 0 };
    const deployedApps = (await this.#apps.findNewestFirst()).filter(app => app.productionDeploymentRef);

    for (const app of deployedApps) {
      const outcome = dryRun ? "would_rotate" : await this.#rotateLogged(app);

      summary[outcome] += 1;
    }

    this.#logger.info({ event: "PULL_CREDENTIAL_ROTATION_FINISHED", dryRun, ...summary });

    return summary;
  }

  async #rotateLogged(app: AppOutput): Promise<PullCredentialRotationOutcome> {
    try {
      const outcome = await this.#rotate(app.id);

      this.#logger.info({ event: "PULL_CREDENTIAL_ROTATED", appId: app.id, outcome });

      return outcome;
    } catch (error) {
      this.#logger.error({ event: "PULL_CREDENTIAL_ROTATION_FAILED", appId: app.id, error });

      return "failed";
    }
  }

  /** A release in progress writes a credential of its own, so the App is left to it rather than raced; the credential is committed before the lock, which its foreign key check would wait on. */
  async #rotate(appId: string): Promise<PullCredentialRotationOutcome> {
    if ((await this.appBuildRepository.findUnfinishedByAppId(appId)).length > 0) return "release_in_progress";

    const { credentials, credentialId } = await this.txService.outsideTransaction(() => this.imageRegistryService.issuePullCredentials(appId));

    return await this.txService.transaction(async () => {
      const app = await this.#apps.lockById(appId);

      if (!app) return "app_gone";
      if ((await this.appBuildRepository.findUnfinishedByAppId(appId)).length > 0) return "release_in_progress";

      const written = !!credentials && !!credentialId && (await this.txService.outsideTransaction(() => this.runtime.updatePullCredentials(app, credentials)));

      if (!written) return "not_running";

      await this.#apps.updateById(appId, { registryCredentialId: credentialId });
      await this.imageRegistryService.revokePullCredentialsOtherThan(appId, credentialId);

      return "rotated";
    });
  }

  get #apps(): AppRepository {
    return this.appRepository.unscoped("git-deployment-pull-credential-rotation");
  }
}
