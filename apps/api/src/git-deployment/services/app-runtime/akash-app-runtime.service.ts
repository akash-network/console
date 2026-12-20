import type { AnyAbility } from "@casl/ability";
import createError, { isHttpError } from "http-errors";
import { dump } from "js-yaml";
import { inject, singleton } from "tsyringe";

import { AbilityService } from "@src/auth/services/ability/ability.service";
import { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import { type CreateLogger, JobQueueService, LOGGER_FACTORY } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { GENERATED_SERVICE_NAME } from "@src/deployment/config/sdl.config";
import type { DeploymentResponse, GetDeploymentResponse } from "@src/deployment/http-schemas/deployment.schema";
import { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
import { CreateDeployment, createDeploymentKeyFor } from "@src/deployment/services/create-deployment/create-deployment.job";
import { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { DeploymentWriterService } from "@src/deployment/services/deployment-writer/deployment-writer.service";
import { appDeploymentSdl, buildLeaseSdl } from "@src/git-deployment/lib/app-sdl/app-sdl";
import { BUILD_RUNNER_SCRIPT, type RegistryCredentials } from "@src/git-deployment/lib/build-runner/build-runner";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";
import type { AppOutput } from "@src/git-deployment/repositories/app/app.repository";
import { OrganizationContextResolver } from "@src/organization/services/organization-context/organization-context.resolver";
import { AuditorService } from "@src/provider/services/auditors/auditors.service";
import { UserRepository } from "@src/user/repositories";
import { type AppOwner, type AppRelease, type AppRuntime, AppRuntimeBusyError, type AppRuntimeStatus, type BuildRun, type BuildState } from "./app-runtime";

/** A lease that never got its build to report is closed by the deployment's own runtime limit, whatever happens to Console. */
const BUILD_LEASE_RUNTIME_LIMIT_HOURS = 1;
const ACTIVE_STATE = "active";

type Owner = { userId: string; ability: AnyAbility };

/** Builds and Apps are ordinary deployments of the App owner's managed wallet, paid from the same balance and bound by the same limits. */
@singleton()
export class AkashAppRuntimeService implements AppRuntime {
  readonly keepsFinishedBuildsAlive = true;

  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly deploymentWriterService: DeploymentWriterService,
    private readonly deploymentReaderService: DeploymentReaderService,
    private readonly deploymentRepository: DeploymentRepository,
    private readonly auditorService: AuditorService,
    private readonly userRepository: UserRepository,
    private readonly organizationContextResolver: OrganizationContextResolver,
    private readonly abilityService: AbilityService,
    private readonly executionContextService: ExecutionContextService,
    private readonly walletReaderService: WalletReaderService,
    private readonly jobQueueService: JobQueueService,
    @InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: AkashAppRuntimeService.name });
  }

  async assertCanStartBuild(owner: AppOwner): Promise<void> {
    const sdl = await this.#buildLeaseSdlOf({ builderImage: this.config.GIT_DEPLOYMENTS_BUILDER_IMAGE, script: BUILD_RUNNER_SCRIPT, env: {} });

    await this.#asOwnerOf(owner, async ({ userId }) => {
      await this.deploymentWriterService.assertCanFundCreate({ sdl, projectId: owner.projectId ?? undefined, userId });
    });
  }

  async startBuild(app: AppOutput, run: BuildRun): Promise<string> {
    const sdl = await this.#buildLeaseSdlOf(run);

    return await this.#asOwnerOf(app, async ({ userId }) => {
      const { dseq } = await this.deploymentWriterService.createInBackground({
        sdl,
        name: `Build of ${app.name}`,
        projectId: app.projectId ?? undefined,
        runtimeLimitHours: BUILD_LEASE_RUNTIME_LIMIT_HOURS,
        userId,
        autoLease: true
      });

      return dseq;
    });
  }

  async #buildLeaseSdlOf({ builderImage, script, env }: Omit<BuildRun, "buildId">): Promise<string> {
    const auditors = (await this.auditorService.getAuditors()).map(({ address }) => address);
    const sdl = buildLeaseSdl({
      image: builderImage,
      script,
      env,
      resources: {
        cpu: this.config.GIT_DEPLOYMENTS_BUILD_CPU,
        memory: this.config.GIT_DEPLOYMENTS_BUILD_MEMORY,
        storage: this.config.GIT_DEPLOYMENTS_BUILD_STORAGE
      },
      auditors
    });

    return dump(sdl, { lineWidth: -1 });
  }

  async stopBuild(app: AppOutput, buildRef: string): Promise<void> {
    await this.#close(app, buildRef);
  }

  /** Read off the chain alone, without asking the provider, so a provider that stopped answering cannot make a build look alive. */
  async getBuildState(app: AppOutput, buildRef: string): Promise<BuildState> {
    return await this.#asOwnerOf(app, async ({ userId }) => {
      const wallet = await this.walletReaderService.getWalletByUserId(userId);

      try {
        const deployment = await this.deploymentReaderService.findByWalletAndDseqWithoutProviderStatus(wallet, buildRef);

        return hasEnded(deployment) ? "gone" : "alive";
      } catch (error) {
        if (isNotFound(error)) return "alive";

        throw error;
      }
    });
  }

  async deploy(app: AppOutput, release: AppRelease): Promise<string> {
    return await this.#asOwnerOf(app, async ({ userId, ability }) => {
      const dseq = app.productionDeploymentRef;
      const previous = dseq ? await this.#findDeployment(userId, dseq) : undefined;

      if (dseq && !previous && (await this.#isCreateQueued(userId, dseq))) {
        throw new AppRuntimeBusyError(`The previous deployment ${dseq} of App ${app.id} is still being created`);
      }

      if (dseq && previous && isLeased(previous)) {
        await this.deploymentWriterService.patchByUserIdAndDseq(
          userId,
          dseq,
          { services: { [GENERATED_SERVICE_NAME]: { image: release.image, ...(release.credentials && { credentials: release.credentials }) } } },
          ability
        );

        return dseq;
      }

      if (dseq && previous?.deployment.state === ACTIVE_STATE) await this.#close(app, dseq);

      const created = await this.deploymentWriterService.createInBackground({
        sdl: appSdlOf(app, release),
        name: app.name,
        projectId: app.projectId ?? undefined,
        userId,
        autoLease: true
      });

      return created.dseq;
    });
  }

  async assertCanDeploy(app: AppOutput, release: AppRelease): Promise<void> {
    await this.#asOwnerOf(app, async ({ userId }) => {
      const dseq = app.productionDeploymentRef;
      const previous = dseq ? await this.#findDeployment(userId, dseq) : undefined;

      if (previous && isLeased(previous)) return;
      if (dseq && !previous && (await this.#isCreateQueued(userId, dseq))) return;

      await this.deploymentWriterService.assertCanFundCreate({ sdl: appSdlOf(app, release), projectId: app.projectId ?? undefined, userId });
    });
  }

  async updatePullCredentials(app: AppOutput, credentials: RegistryCredentials): Promise<boolean> {
    const dseq = app.productionDeploymentRef;

    if (!dseq) return false;

    return await this.#asOwnerOf(app, async ({ userId, ability }) => {
      const deployment = await this.#findDeployment(userId, dseq);

      if (!deployment || !isLeased(deployment)) return false;

      await this.deploymentWriterService.patchByUserIdAndDseq(userId, dseq, { services: { [GENERATED_SERVICE_NAME]: { credentials } } }, ability);

      return true;
    });
  }

  async getStatus(app: AppOutput): Promise<AppRuntimeStatus> {
    const dseq = app.productionDeploymentRef;

    if (!dseq) return { state: "gone" };

    return await this.#asOwnerOf(app, async ({ userId }) => {
      const deployment = await this.#findDeployment(userId, dseq);

      if (!deployment) return { state: "pending" };
      if (deployment.deployment.state !== ACTIVE_STATE) return { state: "gone" };

      const service = deployment.leases[0]?.status?.services[GENERATED_SERVICE_NAME];
      const uri = service?.uris[0];
      const isRolledOut = !!service && service.total > 0 && service.ready_replicas >= service.total && service.updated_replicas >= service.total;

      return uri && isRolledOut ? { state: "ready", url: `http://${uri}` } : { state: "pending" };
    });
  }

  async isDeploymentOpen(owner: AppOwner, deploymentRef: string): Promise<boolean> {
    return await this.#asOwnerOf(owner, async ({ userId }) => {
      const wallet = await this.walletReaderService.getWalletByUserId(userId);
      const deployment = await this.deploymentRepository.findByOwnerAndDseq(wallet.address, deploymentRef);

      return !deployment?.closedHeight;
    });
  }

  async remove(app: AppOutput): Promise<void> {
    if (app.productionDeploymentRef) await this.#close(app, app.productionDeploymentRef);
  }

  /** A deployment missing from the chain while its create is still queued would appear after the close, so the close is refused until the create has run. */
  async #close(app: AppOutput, dseq: string): Promise<void> {
    await this.#asOwnerOf(app, async ({ userId }) => {
      try {
        await this.deploymentWriterService.closeInBackgroundByUserIdAndDseq(userId, dseq);
      } catch (error) {
        if (!isNotFound(error)) throw error;
        if (await this.#isCreateQueued(userId, dseq)) throw createError(409, "This deployment is still being created. Try again in a minute.");

        this.#logger.warn({ event: "APP_DEPLOYMENT_CLOSE_SKIPPED", appId: app.id, dseq, reason: "The deployment is not on chain" });
      }
    });
  }

  async #isCreateQueued(userId: string, dseq: string): Promise<boolean> {
    const wallet = await this.walletReaderService.getWalletByUserId(userId);

    return !!(await this.jobQueueService.findPendingJobData(CreateDeployment, createDeploymentKeyFor({ walletId: wallet.id, dseq })));
  }

  /** Undefined while a create accepted in the background has not reached the chain yet. */
  async #findDeployment(userId: string, dseq: string) {
    try {
      return await this.deploymentReaderService.findByUserIdAndDseq(userId, dseq);
    } catch (error) {
      if (isNotFound(error)) return undefined;

      throw error;
    }
  }

  /** Jobs and webhooks carry no caller, so the App's owner is set up as one: the wallet and the checks every deployment goes through are theirs. */
  async #asOwnerOf<R>(app: Pick<AppOutput, "userId" | "organizationId">, work: (owner: Owner) => Promise<R>): Promise<R> {
    const user = await this.userRepository.findById(app.userId);

    if (!user) throw new Error(`User ${app.userId}, the owner of this App, no longer exists`);

    const context = await this.organizationContextResolver.resolveBoundTo(user, app.organizationId);

    return await this.executionContextService.runWithContext(async () => {
      this.executionContextService.set("CURRENT_USER", user);
      this.executionContextService.set("ORGANIZATION_CONTEXT", context);
      const ability = this.abilityService.getAbilityFor("REGULAR_USER", user);
      this.executionContextService.set("ABILITY", ability);

      return await work({ userId: user.id, ability });
    });
  }
}

function appSdlOf(app: AppOutput, { image, credentials }: AppRelease): string {
  return dump(appDeploymentSdl({ image, credentials, env: app.env, port: app.port, resources: app }), { lineWidth: -1 });
}

/** A deployment no provider holds never runs the image it is moved to, so only a leased one is updated in place. */
function isLeased({ deployment, leases }: GetDeploymentResponse["data"]): boolean {
  return deployment.state === ACTIVE_STATE && leases.some(lease => lease.state === ACTIVE_STATE);
}

/** A build lease that has not been leased yet is still being set up; one whose every lease closed has lost its provider. */
function hasEnded({ deployment, leases }: DeploymentResponse): boolean {
  return deployment.state !== ACTIVE_STATE || (leases.length > 0 && leases.every(lease => lease.state !== ACTIVE_STATE));
}

function isNotFound(error: unknown): boolean {
  return isHttpError(error) && error.status === 404;
}
