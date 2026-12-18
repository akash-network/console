import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import { type CreateLogger, JobQueueService, LOGGER_FACTORY } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { BUILD_RUNNER_SCRIPT, buildRunnerEnv, type RegistryCredentials } from "@src/git-deployment/lib/build-runner/build-runner";
import { matchesReportToken, mintReportToken } from "@src/git-deployment/lib/report-token/report-token";
import { parseRepositoryReference } from "@src/git-deployment/lib/repository-reference/repository-reference";
import type { AppBuildStatus, AppBuildTrigger } from "@src/git-deployment/model-schemas";
import { InjectAppRuntime } from "@src/git-deployment/providers/app-runtime.provider";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";
import { type AppOutput, AppRepository, isAppBusy } from "@src/git-deployment/repositories/app/app.repository";
import { type AppBuildOutput, AppBuildRepository, UNFINISHED_BUILD_STATUSES } from "@src/git-deployment/repositories/app-build/app-build.repository";
import { GithubInstallationRepository } from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import { AdvanceAppBuild } from "@src/git-deployment/services/advance-app-build/advance-app-build.job";
import { type AppRuntime, AppRuntimeBusyError } from "@src/git-deployment/services/app-runtime/app-runtime";
import { type GithubCommit, GithubService } from "@src/git-deployment/services/github/github.service";
import {
  type BuildRegistryCredentials,
  ImageRegistryService,
  type IssuedPullCredentials
} from "@src/git-deployment/services/image-registry/image-registry.service";
import { PruneAppImages, pruneAppImagesOptionsFor } from "@src/git-deployment/services/prune-app-images/prune-app-images.job";

const WATCH_INTERVAL_MS = 5_000;
const MINUTE_MS = 60_000;
const MB = 1024 * 1024;
const GB = 1024 * MB;
const PROGRESS_CHECK_INTERVAL_MS = MINUTE_MS;
const STOP_RETRY_DELAY_MS = MINUTE_MS;
/** The runner reports at least every 30 seconds, even while the build prints nothing. */
const MAX_RUNNER_SILENCE_MS = 5 * MINUTE_MS;
/** Covers creating the lease, waiting for a bid and pulling the builder image before the runner sends its first line. */
const MAX_RUNNER_START_MS = 15 * MINUTE_MS;
const ESCAPE = String.fromCharCode(27);
const NUL = String.fromCharCode(0);
const TERMINAL_CONTROL_SEQUENCES = new RegExp(`${ESCAPE}\\[[0-9;?]*[ -/]*[@-~]|${NUL}`, "g");
const LOG_CUT_NOTICE = "\n[The build log reached its size limit and was cut here]\n";

export const BUILD_FAILED_MESSAGE = "The build failed. The build log shows what went wrong.";
export const NO_IMAGE_MESSAGE = "The build finished without pushing an image.";
export const IMAGE_SIZE_UNKNOWN_MESSAGE =
  "Console could not measure the image this build pushed, so it was not deployed. Deploy again, and contact support if this keeps happening.";
export const UNBOUND_IMAGE_MESSAGE =
  "Console could not confirm that the image tagged for this build is the one the build pushed, so it was not deployed. Deploy again to retry.";
export const SUPERSEDED_MESSAGE = "Replaced by a newer deployment.";
export const NOT_DEPLOYABLE_MESSAGE = "Only a deployment that became ready can be rolled back to";
export const NOT_READY_MESSAGE = "The deployment did not become ready in time.";
export const MAX_COMMIT_AUTHOR_LENGTH = 255;
export const STOPPED_MESSAGE = "The app stopped before it became ready. Check that it listens on the port set for this App.";
export const RUNNER_SILENT_MESSAGE =
  "The build was interrupted because the machine running it stopped responding. Your code did not cause this; deploy again to retry.";
export const RUNNER_NEVER_STARTED_MESSAGE =
  "The build was interrupted because no machine started running it in time. Your code did not cause this; deploy again to retry.";
export const LEASE_CLOSED_MESSAGE =
  "The build was interrupted because the provider running it ended its lease. Your code did not cause this; deploy again to retry.";

type BuildInterruption = "runner_silent" | "runner_never_started" | "lease_closed" | "time_limit";

type BuildResult = { status: "succeeded" | "failed"; digest?: string };

type QueuedBuild = { trigger: AppBuildTrigger; branch: string; commit: GithubCommit; requestedAt?: Date };

export type PushedCommit = { appId: string; branch: string; commit: GithubCommit; receivedAt: string };

/** A build dated at the very moment of the push only stands for it when it is of the same commit, which is the push having been handled once already. */
function supersedes(build: Pick<AppBuildOutput, "createdAt" | "commitSha">, { commit, receivedAt }: Pick<PushedCommit, "commit" | "receivedAt">): boolean {
  const pushedAt = Date.parse(receivedAt);
  const builtAt = build.createdAt.getTime();

  return builtAt > pushedAt || (builtAt === pushedAt && build.commitSha === commit.sha);
}

/** Carries a build from a commit to a running deployment. Every step re-reads the build and moves it on only from the status it expects, so a retry or a late report changes nothing. */
@singleton()
export class AppBuildService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly appRepository: AppRepository,
    private readonly appBuildRepository: AppBuildRepository,
    private readonly githubInstallationRepository: GithubInstallationRepository,
    private readonly userWalletRepository: UserWalletRepository,
    private readonly githubService: GithubService,
    private readonly imageRegistryService: ImageRegistryService,
    private readonly jobQueueService: JobQueueService,
    private readonly txService: TxService,
    private readonly coreConfigService: CoreConfigService,
    @InjectAppRuntime() private readonly runtime: AppRuntime,
    @InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: AppBuildService.name });
  }

  /** One build at a time per App: a newer commit replaces whatever has not finished. */
  async queue(app: AppOutput, { trigger, branch, commit, requestedAt }: QueuedBuild): Promise<AppBuildOutput> {
    return await this.txService.transaction(async () => {
      await this.#lockExisting(app.id);
      await this.cancelUnfinished(app);
      const build = await this.appBuildRepository.create({
        appId: app.id,
        trigger,
        branch,
        commitSha: commit.sha,
        commitMessage: commit.message,
        commitAuthor: commit.author?.slice(0, MAX_COMMIT_AUTHOR_LENGTH) ?? null,
        createdAt: requestedAt
      });
      await this.jobQueueService.enqueue(new AdvanceAppBuild({ buildId: build.id, step: "start" }));

      return build;
    });
  }

  /** A pushed build is dated by when its push arrived, so pushes handled late, twice or out of order still replace each other in the order GitHub sent them. */
  async queuePushed({ appId, branch, commit, receivedAt }: PushedCommit): Promise<void> {
    const build = await this.txService.transaction(async () => {
      const app = await this.appRepository.unscoped("git-deployment-builds").lockById(appId);

      if (!app?.autoDeploy || app.productionBranch !== branch) return undefined;

      const [newest] = await this.appBuildRepository.findNewestFirstByAppId(app.id, 1);

      if (newest && supersedes(newest, { commit, receivedAt })) return undefined;

      return await this.queue(app, { trigger: "push", branch, commit, requestedAt: new Date(receivedAt) });
    });

    if (build) this.#logger.info({ event: "APP_BUILD_QUEUED_FROM_PUSH", appId, buildId: build.id });
  }

  /** Points production back at an image that was already built, so nothing is built again. */
  async queueRollback(app: AppOutput, target: AppBuildOutput): Promise<AppBuildOutput> {
    return await this.txService.transaction(async () => {
      await this.#lockExisting(app.id);
      const image = await this.#findRetainedImageOf(target.id);
      await this.cancelUnfinished(app);
      const build = await this.appBuildRepository.create({
        appId: app.id,
        trigger: "rollback",
        status: "deploying",
        branch: target.branch,
        commitSha: target.commitSha,
        commitMessage: target.commitMessage,
        commitAuthor: target.commitAuthor,
        image,
        startedAt: new Date()
      });
      await this.jobQueueService.enqueue(new AdvanceAppBuild({ buildId: build.id, step: "deploy" }));

      return build;
    });
  }

  /** Read under the App's lock, which pruning takes too, so a rollback never points at an image pruned since it was asked for. */
  async #findRetainedImageOf(buildId: string): Promise<string> {
    const image = (await this.appBuildRepository.findById(buildId))?.image;

    if (!image) throw createError(409, NOT_DEPLOYABLE_MESSAGE, { errorCode: "app_build_not_deployable" });

    return image;
  }

  /** Call it in the transaction that ends a build or removes its App, so the prune is queued exactly when that change commits. */
  async queueImagePrune(appId: string): Promise<void> {
    await this.jobQueueService.enqueue(new PruneAppImages({ appId }), pruneAppImagesOptionsFor(appId));
  }

  /** Call it holding the App's lock. Build leases are stopped only once the cancellation has committed, so a failed transaction never stops a build that is still recorded as running. */
  async cancelUnfinished(app: AppOutput): Promise<void> {
    const unfinished = await this.appBuildRepository.findUnfinishedByAppId(app.id);

    if (unfinished.length) await this.queueImagePrune(app.id);

    for (const build of unfinished) {
      const cancelled = await this.appBuildRepository.transition(build.id, UNFINISHED_BUILD_STATUSES, {
        status: "cancelled",
        error: SUPERSEDED_MESSAGE,
        finishedAt: new Date()
      });

      if (cancelled?.buildRef) this.txService.afterCommit(() => void this.#stopBuild(app, cancelled));
    }
  }

  async start(buildId: string): Promise<void> {
    const build = await this.appBuildRepository.findById(buildId);
    const app = build?.status === "queued" ? await this.#findApp(build.appId) : undefined;

    if (!build || !app) return;

    const registry = await this.#issueRegistryCredentialsOrFail(buildId);

    if (!registry) return;

    const { token, hash } = mintReportToken();
    const timeoutMinutes = this.config.GIT_DEPLOYMENTS_BUILD_TIMEOUT_MINUTES;
    const building = await this.txService.transaction(async () => {
      const moved = await this.appBuildRepository.transition(buildId, ["queued"], {
        status: "building",
        reportTokenHash: hash,
        registrySecretHash: registry.secretHash,
        startedAt: new Date()
      });

      if (moved) {
        await this.jobQueueService.enqueue(new AdvanceAppBuild({ buildId, step: "expire" }), { startAfter: new Date(Date.now() + timeoutMinutes * MINUTE_MS) });
        await this.#checkLater(buildId);
      }

      return moved;
    });

    if (!building) return;

    try {
      const buildRef = await this.runtime.startBuild(app, {
        buildId,
        builderImage: this.config.GIT_DEPLOYMENTS_BUILDER_IMAGE,
        script: BUILD_RUNNER_SCRIPT,
        env: await this.#runnerEnvFor(app, building, { reportToken: token, registryCredentials: registry.credentials })
      });
      const recorded = await this.appBuildRepository.transition(buildId, ["building"], { buildRef });

      if (!recorded) await this.#stopBuild(app, { id: buildId, buildRef });
    } catch (error) {
      this.#logger.error({ event: "APP_BUILD_START_FAILED", buildId, error });
      await this.#fail(buildId, ["building"], `The build could not start: ${messageOf(error)}`);
    }
  }

  /** A chunk carries the offset the build believes it has reached, so one Console already holds, in whole or in part, is not stored twice; an empty one only says the build is still working. */
  async appendLogs(buildId: string, token: string, offset: number, chunk: Buffer): Promise<void> {
    const build = await this.#authenticateReport(buildId, token);
    const alreadyStored = build.logsReceivedBytes - offset;

    if (alreadyStored < 0) throw createError(409, "The build log is missing the part before this chunk");
    if (build.status !== "building") return;
    if (alreadyStored >= chunk.length) return await this.appBuildRepository.touch(buildId);

    const fresh = chunk.subarray(alreadyStored);
    const appended = await this.appBuildRepository.appendLogs(buildId, {
      receivedBytes: build.logsReceivedBytes,
      chunkBytes: fresh.length,
      text: this.#storedTextOf(fresh, build.logsReceivedBytes)
    });

    if (!appended) throw createError(409, "Another part of the build log was stored at the same time. Send this part again.");
  }

  /** Success counts only once the registry's tag for the build resolves to the digest the build itself pushed, since every push token of the App can write that tag. */
  async reportResult(buildId: string, token: string, { status, digest }: BuildResult): Promise<void> {
    const build = await this.#authenticateReport(buildId, token);

    if (build.status !== "building") return;

    if (status === "succeeded" && !digest) {
      await this.#refuseUnboundImage(build, { reportedDigest: undefined, taggedDigest: undefined });
      return;
    }

    const image = status === "succeeded" ? await this.imageRegistryService.findPushedImage({ appId: build.appId, buildId }) : undefined;

    if (!image) {
      await this.#failAndStop(build, status === "succeeded" ? NO_IMAGE_MESSAGE : BUILD_FAILED_MESSAGE);
      return;
    }

    if (image.digest !== digest) {
      await this.#refuseUnboundImage(build, { reportedDigest: digest, taggedDigest: image.digest });
      return;
    }

    if (image.bytes === undefined) {
      await this.#failAndStop(build, IMAGE_SIZE_UNKNOWN_MESSAGE);
      return;
    }

    const oversizedImage = await this.#oversizedImageMessageOf(build.appId, image.bytes);

    if (oversizedImage) {
      await this.#failAndStop(build, oversizedImage);
      return;
    }

    await this.txService.transaction(async () => {
      const deploying = await this.appBuildRepository.transition(buildId, ["building"], { status: "deploying", image: image.reference });

      if (deploying) await this.jobQueueService.enqueue(new AdvanceAppBuild({ buildId, step: "deploy" }));
    });
  }

  async #refuseUnboundImage(build: AppBuildOutput, digests: { reportedDigest: string | undefined; taggedDigest: string | undefined }): Promise<void> {
    const failed = await this.#failAndStop(build, UNBOUND_IMAGE_MESSAGE);

    if (failed) this.#logger.warn({ event: "APP_BUILD_IMAGE_NOT_BOUND_TO_BUILD", appId: build.appId, buildId: build.id, ...digests });
  }

  /** Holds the App's lock across the runtime change, so a newer build or a removal waits for it and a build superseded meanwhile changes nothing; the pull credential is committed before the lock, so an overlapping run may have revoked it by then. */
  async deploy(buildId: string): Promise<void> {
    const build = await this.appBuildRepository.findById(buildId);
    const app = build?.status === "deploying" ? await this.#findApp(build.appId) : undefined;

    if (!build?.image || !app) return;

    await this.#stopBuild(app, build);

    let credentialToRevokeOnFailure: string | null = null;

    try {
      const { credentials, credentialId } = await this.#issuePullCredentialsBeforeLocking(app.id);
      credentialToRevokeOnFailure = credentialId;

      const outcome = await this.txService.transaction(async () => {
        const lockedApp = await this.appRepository.unscoped("git-deployment-builds").lockById(app.id);
        const current = await this.appBuildRepository.findById(buildId);

        if (!lockedApp || current?.status !== "deploying" || !current.image) return "skipped";
        if (credentialId && !(await this.imageRegistryService.isPullCredentialActive(credentialId))) return "credential_revoked";

        const release = { image: current.image, credentials };
        const productionDeploymentRef = await this.txService.outsideTransaction(() => this.runtime.deploy(lockedApp, release));
        if (productionDeploymentRef === lockedApp.productionDeploymentRef) credentialToRevokeOnFailure = null;
        const deadline = new Date(Date.now() + this.config.GIT_DEPLOYMENTS_DEPLOY_TIMEOUT_MINUTES * MINUTE_MS).toISOString();

        await this.appRepository
          .unscoped("git-deployment-builds")
          .updateById(app.id, { productionDeploymentRef, ...(credentialId && { registryCredentialId: credentialId }) });
        if (credentialId) await this.imageRegistryService.revokePullCredentialsOtherThan(app.id, credentialId);
        await this.#watchLater(buildId, deadline);

        return "deployed";
      });

      if (outcome === "credential_revoked") await this.#deployLater(buildId);
    } catch (error) {
      if (credentialToRevokeOnFailure) await this.imageRegistryService.revokePullCredential(credentialToRevokeOnFailure);
      if (error instanceof AppRuntimeBusyError || isAppBusy(error)) return await this.#deployLater(buildId);

      this.#logger.error({ event: "APP_DEPLOY_FAILED", buildId, error });
      await this.#fail(buildId, ["deploying"], `The deployment could not be updated: ${messageOf(error)}`);
    }
  }

  /** Committed on its own before the App is locked: a failure after the deployment took the credential must not roll it back, and its foreign key check would wait on the App's lock. */
  async #issuePullCredentialsBeforeLocking(appId: string): Promise<IssuedPullCredentials> {
    return await this.txService.outsideTransaction(() => this.imageRegistryService.issuePullCredentials(appId));
  }

  async watch(buildId: string, deadline: string | undefined): Promise<void> {
    const build = await this.appBuildRepository.findById(buildId);
    const app = build?.status === "deploying" ? await this.#findApp(build.appId) : undefined;

    if (!build || !app || !deadline) return;

    const { state, url } = await this.runtime.getStatus(app);

    if (state === "ready") {
      try {
        await this.#promoteToProduction(app.id, buildId, url);
      } catch (error) {
        if (!isAppBusy(error)) throw error;

        await this.#watchLater(buildId, deadline);
      }
      return;
    }

    if (state === "gone") return await this.#fail(buildId, ["deploying"], STOPPED_MESSAGE);
    if (Date.now() >= Date.parse(deadline)) return await this.#fail(buildId, ["deploying"], NOT_READY_MESSAGE);

    await this.#watchLater(buildId, deadline);
  }

  /** Takes the App's lock before touching the build, the order every other change to an App takes them in. */
  async #promoteToProduction(appId: string, buildId: string, productionUrl: string | undefined): Promise<void> {
    await this.txService.transaction(async () => {
      const apps = this.appRepository.unscoped("git-deployment-builds");

      if (!(await apps.lockById(appId))) return;

      const ready = await this.appBuildRepository.transition(buildId, ["deploying"], { status: "ready", finishedAt: new Date() });

      if (!ready) return;

      await apps.updateById(appId, { productionBuildId: buildId, productionUrl });
      await this.queueImagePrune(appId);
    });
  }

  async expire(buildId: string): Promise<void> {
    const build = await this.appBuildRepository.findById(buildId);

    if (build?.status !== "building") return;

    await this.#interrupt(build, "time_limit");
  }

  /** Runs every minute while the build is building, so a build whose lease ended or whose runner went silent is failed long before its time limit. */
  async check(buildId: string): Promise<void> {
    const build = await this.appBuildRepository.findById(buildId);

    if (build?.status !== "building") return;

    const interruption = (await this.#findLeaseLoss(build)) ?? findSilence(build, Date.now());

    if (interruption) return await this.#interrupt(build, interruption);

    await this.#checkLater(buildId);
  }

  /** Lets the error through, so the queue tries again until the build lease is stopped. */
  async stop(buildId: string, buildRef: string | undefined): Promise<void> {
    const build = buildRef ? await this.appBuildRepository.findById(buildId) : undefined;
    const app = build ? await this.#findApp(build.appId) : undefined;

    if (app && buildRef) await this.runtime.stopBuild(app, buildRef);
  }

  /** A failed read of the lease is no sign the build is gone, so the check goes on with what the build last reported. */
  async #findLeaseLoss(build: AppBuildOutput): Promise<BuildInterruption | undefined> {
    const app = build.buildRef ? await this.#findApp(build.appId) : undefined;

    if (!app || !build.buildRef) return undefined;

    try {
      return (await this.runtime.getBuildState(app, build.buildRef)) === "gone" ? "lease_closed" : undefined;
    } catch (error) {
      this.#logger.warn({ event: "APP_BUILD_LEASE_CHECK_FAILED", buildId: build.id, buildRef: build.buildRef, error });
      return undefined;
    }
  }

  async #interrupt(build: AppBuildOutput, reason: BuildInterruption): Promise<void> {
    const failed = await this.#failAndStop(build, this.#interruptionMessageOf(reason));

    if (failed) this.#logger.warn({ event: "APP_BUILD_INTERRUPTED", appId: build.appId, buildId: build.id, buildRef: build.buildRef, reason });
  }

  #interruptionMessageOf(reason: BuildInterruption): string {
    if (reason === "runner_silent") return RUNNER_SILENT_MESSAGE;
    if (reason === "runner_never_started") return RUNNER_NEVER_STARTED_MESSAGE;
    if (reason === "lease_closed") return LEASE_CLOSED_MESSAGE;

    return `The build reached its time limit of ${this.config.GIT_DEPLOYMENTS_BUILD_TIMEOUT_MINUTES} minutes.`;
  }

  async #oversizedImageMessageOf(appId: string, imageBytes: number): Promise<string | undefined> {
    const isTrial = await this.#isOnTrial(appId);
    const limitBytes = (isTrial ? this.config.GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB : this.config.GIT_DEPLOYMENTS_MAX_IMAGE_MB) * MB;

    if (imageBytes <= limitBytes) return undefined;

    const overLimit = `The image this build pushed is ${describeSize(imageBytes)}, over the ${describeSize(limitBytes)} image limit`;

    return isTrial
      ? `${overLimit} of a free trial. Make the image smaller, or add credits to your account to raise the limit to ${describeSize(this.config.GIT_DEPLOYMENTS_MAX_IMAGE_MB * MB)}.`
      : `${overLimit}. Make the image smaller, for example by leaving build tools, test data and caches out of it.`;
  }

  /** The App's deployments are paid from its organization's wallet, so that wallet decides the App's limits, and without one the trial's stricter limits apply. */
  async #isOnTrial(appId: string): Promise<boolean> {
    const app = await this.#findApp(appId);
    const wallet = app && (await this.userWalletRepository.unscoped("git-deployment-builds").findOneByOrganizationId(app.organizationId));

    return wallet?.isTrialing !== false;
  }

  async #runnerEnvFor(
    app: AppOutput,
    build: AppBuildOutput,
    { reportToken, registryCredentials }: { reportToken: string; registryCredentials: RegistryCredentials | undefined }
  ): Promise<Record<string, string>> {
    const reference = parseRepositoryReference(app.repository);
    const callbackBaseUrl = this.config.GIT_DEPLOYMENTS_CALLBACK_BASE_URL ?? this.coreConfigService.get("SERVER_ORIGIN");

    if (!reference) throw new Error("The repository name of this App cannot be read");

    return buildRunnerEnv({
      repository: app.repository,
      cloneUrl: this.githubService.cloneUrl(reference),
      gitToken: await this.#gitTokenFor(app),
      commitSha: build.commitSha,
      rootDirectory: app.rootDirectory,
      image: this.imageRegistryService.pushReferenceOf({ appId: app.id, buildId: build.id }),
      registryCredentials,
      insecureRegistryHost: this.imageRegistryService.insecureHost,
      runImage: this.config.GIT_DEPLOYMENTS_RUN_IMAGE,
      reportUrl: `${callbackBaseUrl}/v1/app-builds/${build.id}`,
      reportToken,
      timeoutSeconds: this.config.GIT_DEPLOYMENTS_BUILD_TIMEOUT_MINUTES * 60,
      maxSourceKb: this.config.GIT_DEPLOYMENTS_MAX_SOURCE_KB,
      appEnv: app.env,
      keepAlive: this.runtime.keepsFinishedBuildsAlive
    });
  }

  async #gitTokenFor(app: AppOutput): Promise<string | undefined> {
    if (!app.githubInstallationId) return undefined;

    const installation = await this.githubInstallationRepository.unscoped("git-deployment-builds").findById(app.githubInstallationId);
    const reference = parseRepositoryReference(app.repository);

    if (!installation || installation.removedAt || !reference) throw new Error("GitHub access to this repository was removed");

    return await this.githubService.createInstallationToken(installation.installationId, reference);
  }

  #storedTextOf(fresh: Buffer, receivedBytes: number): string {
    const limit = this.config.GIT_DEPLOYMENTS_MAX_BUILD_LOG_BYTES;

    if (receivedBytes >= limit) return "";

    const room = limit - receivedBytes;
    const kept = fresh.subarray(0, room).toString("utf8").replace(TERMINAL_CONTROL_SEQUENCES, "");

    return fresh.length >= room ? `${kept}${LOG_CUT_NOTICE}` : kept;
  }

  async #authenticateReport(buildId: string, token: string): Promise<AppBuildOutput> {
    const build = await this.appBuildRepository.findById(buildId);

    if (!build || !matchesReportToken(token, build.reportTokenHash)) throw createError(401, "Unknown build or token");

    return build;
  }

  async #lockExisting(appId: string): Promise<void> {
    if (!(await this.appRepository.unscoped("git-deployment-builds").lockById(appId))) throw createError(404, "App not found");
  }

  async #issueRegistryCredentialsOrFail(buildId: string): Promise<BuildRegistryCredentials | undefined> {
    try {
      return this.imageRegistryService.issueBuildCredentials(buildId);
    } catch (error) {
      this.#logger.error({ event: "APP_BUILD_START_FAILED", buildId, error });
      await this.#fail(buildId, ["queued"], `The build could not start: ${messageOf(error)}`);
      return undefined;
    }
  }

  async #findApp(appId: string): Promise<AppOutput | undefined> {
    return await this.appRepository.unscoped("git-deployment-builds").findById(appId);
  }

  async #watchLater(buildId: string, deadline: string): Promise<void> {
    await this.jobQueueService.enqueue(new AdvanceAppBuild({ buildId, step: "watch", deadline }), { startAfter: new Date(Date.now() + WATCH_INTERVAL_MS) });
  }

  async #deployLater(buildId: string): Promise<void> {
    await this.jobQueueService.enqueue(new AdvanceAppBuild({ buildId, step: "deploy" }), { startAfter: new Date(Date.now() + WATCH_INTERVAL_MS) });
  }

  async #checkLater(buildId: string): Promise<void> {
    await this.jobQueueService.enqueue(new AdvanceAppBuild({ buildId, step: "check" }), { startAfter: new Date(Date.now() + PROGRESS_CHECK_INTERVAL_MS) });
  }

  async #failAndStop(build: AppBuildOutput, message: string): Promise<boolean> {
    const failed = await this.#transitionToFailed(build.id, ["building"], message);
    const app = build.buildRef ? await this.#findApp(build.appId) : undefined;

    if (app) await this.#stopBuild(app, build);

    return !!failed;
  }

  async #fail(buildId: string, from: readonly AppBuildStatus[], error: string): Promise<void> {
    await this.#transitionToFailed(buildId, from, error);
  }

  async #transitionToFailed(buildId: string, from: readonly AppBuildStatus[], error: string): Promise<AppBuildOutput | undefined> {
    return await this.txService.transaction(async () => {
      const failed = await this.appBuildRepository.transition(buildId, from, { status: "failed", error, finishedAt: new Date() });

      if (failed) await this.queueImagePrune(failed.appId);

      return failed;
    });
  }

  /** A build lease that cannot be stopped now is stopped by a later step the queue retries, so stopping never fails the step that asked for it. */
  async #stopBuild(app: AppOutput, { id, buildRef }: Pick<AppBuildOutput, "id" | "buildRef">): Promise<void> {
    if (!buildRef) return;

    try {
      await this.runtime.stopBuild(app, buildRef);
    } catch (error) {
      this.#logger.error({ event: "APP_BUILD_STOP_FAILED", appId: app.id, buildRef, error });
      await this.#stopLater(id, buildRef);
    }
  }

  /** The build lease's own runtime limit is all that is left to end it when even the retry cannot be queued. */
  async #stopLater(buildId: string, buildRef: string): Promise<void> {
    try {
      await this.jobQueueService.enqueue(new AdvanceAppBuild({ buildId, step: "stop", buildRef }), { startAfter: new Date(Date.now() + STOP_RETRY_DELAY_MS) });
    } catch (error) {
      this.#logger.error({ event: "APP_BUILD_STOP_RETRY_NOT_QUEUED", buildId, buildRef, error });
    }
  }
}

/** A runner that never reported is given the time a lease takes to come up; one that did must keep reporting. */
function findSilence({ logsReceivedBytes, updatedAt }: AppBuildOutput, now: number): BuildInterruption | undefined {
  const silentForMs = now - updatedAt.getTime();

  if (logsReceivedBytes === 0) return silentForMs >= MAX_RUNNER_START_MS ? "runner_never_started" : undefined;

  return silentForMs >= MAX_RUNNER_SILENCE_MS ? "runner_silent" : undefined;
}

/** Rounds up, so a size just over a limit never reads as equal to it. */
function describeSize(bytes: number): string {
  const [unit, label] = bytes >= GB ? [GB, "GB"] : [MB, "MB"];

  return `${Math.ceil((bytes / unit) * 10) / 10} ${label}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
