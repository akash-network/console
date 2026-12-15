import createError from "http-errors";
import { singleton } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { DeploymentProjectService } from "@src/deployment/services/deployment-project/deployment-project.service";
import type { CreateAppRequest, InspectAppRepositoryRequest } from "@src/git-deployment/http-schemas/app.schema";
import { type AppPreset, detectPreset, PRESET_MANIFEST_FILES, PRESET_PROBE_FILES } from "@src/git-deployment/lib/detect-preset/detect-preset";
import { parseRepositoryReference, type RepositoryReference } from "@src/git-deployment/lib/repository-reference/repository-reference";
import { InjectAppRuntime } from "@src/git-deployment/providers/app-runtime.provider";
import { type AppOutput, AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import { type AppBuildOutput, AppBuildRepository, type AppBuildSummary } from "@src/git-deployment/repositories/app-build/app-build.repository";
import { GithubInstallationRepository } from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import { AppBuildService } from "@src/git-deployment/services/app-build/app-build.service";
import type { AppRuntime } from "@src/git-deployment/services/app-runtime/app-runtime";
import { type GithubCommit, type GithubRepository, GithubService } from "@src/git-deployment/services/github/github.service";
import { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";

const BUILD_HISTORY_LIMIT = 50;

export type RepositoryAccess = "installation" | "public" | "disconnected";

export type AppView = { app: AppOutput; latestBuild: AppBuildSummary | null; repositoryAccess: RepositoryAccess };

export type RepositoryInspection = {
  repository: string;
  isPrivate: boolean;
  defaultBranch: string;
  branches: string[];
  preset: AppPreset;
  suggestedName: string;
};

type RepositorySource = { repository: string; githubInstallationId?: string | null };

/** `ref` is what GitHub reads, a commit once one is pinned; `branch` only names it to the user. */
type AppSource = { branch: string; ref: string; rootDirectory: string | null };

type ReadableRepository = { reference: RepositoryReference; repository: GithubRepository; token?: string };

@singleton()
export class AppService {
  constructor(
    private readonly appRepository: AppRepository,
    private readonly appBuildRepository: AppBuildRepository,
    private readonly githubInstallationRepository: GithubInstallationRepository,
    private readonly githubService: GithubService,
    private readonly appBuildService: AppBuildService,
    private readonly deploymentProjectService: DeploymentProjectService,
    private readonly authService: AuthService,
    private readonly txService: TxService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly executionContextService: ExecutionContextService,
    @InjectAppRuntime() private readonly runtime: AppRuntime
  ) {}

  /** Reads only a fixed, short list of small files, and everything it reads is treated as text of unknown origin. */
  async inspectRepository(source: InspectAppRepositoryRequest["data"]): Promise<RepositoryInspection> {
    const { reference, repository, token } = await this.#readable(source);
    const [branches, preset] = await Promise.all([
      this.githubService.listBranches(reference, token),
      this.#detectPreset(reference, { branch: repository.defaultBranch, ref: repository.defaultBranch, rootDirectory: source.rootDirectory ?? null }, token)
    ]);

    return {
      repository: repository.fullName,
      isPrivate: repository.isPrivate,
      defaultBranch: repository.defaultBranch,
      branches,
      preset,
      suggestedName: repositoryNameOf(repository.fullName)
    };
  }

  async create(input: CreateAppRequest["data"]): Promise<AppView> {
    const { reference, repository, token } = await this.#readable(input);
    const branch = input.branch ?? repository.defaultBranch;
    const commit = await this.#latestCommit(reference, branch, token);
    const rootDirectory = input.rootDirectory ?? null;
    const preset = await this.#detectPreset(reference, { branch, ref: commit.sha, rootDirectory }, token);
    const projectId = await this.deploymentProjectService.resolveFilingProject(input.projectId);
    const organizationId = this.executionContextService.get("ORGANIZATION_CONTEXT")?.organizationId;

    if (!organizationId) throw createError(404, "Organization not found");

    await this.runtime.assertCanStartBuild({ userId: this.authService.currentUser.id, organizationId, projectId: projectId ?? null });

    return await this.txService.transaction(async () => {
      await this.#holdOrganization(organizationId);
      if (projectId) await this.deploymentProjectService.holdFilingProject(projectId);

      const app = await this.appRepository.accessibleBy(this.authService.ability, "create").create({
        userId: this.authService.currentUser.id,
        projectId,
        name: input.name,
        repository: repository.fullName,
        githubInstallationId: input.githubInstallationId ?? null,
        productionBranch: branch,
        rootDirectory,
        preset: preset.id,
        port: input.port,
        cpu: input.cpu,
        memory: input.memory,
        storage: input.storage,
        env: input.env
      });
      const latestBuild = await this.appBuildService.queue(app, { trigger: "import", branch, commit });

      return { app, latestBuild, repositoryAccess: app.githubInstallationId ? "installation" : "public" };
    });
  }

  /** Deleting a team counts its Git deployments under this same row lock, so one created at that moment is either counted or refused here. */
  async #holdOrganization(organizationId: string): Promise<void> {
    const organization = await this.organizationRepository.findOneByAndLock({ id: organizationId, deletedAt: null }, { strength: "no key update" });

    if (!organization) throw createError(404, "Organization not found");
  }

  async list(): Promise<AppView[]> {
    const apps = await this.appRepository.accessibleBy(this.authService.ability, "read").findNewestFirst();
    const connected = await this.#connectedInstallationIds();

    return await Promise.all(apps.map(app => this.#viewOf(app, connected)));
  }

  async get(id: string): Promise<AppView> {
    return await this.#viewOf(await this.#find(id, "read"), await this.#connectedInstallationIds());
  }

  /** Closes what the App runs before forgetting it, so deleting an App never leaves a deployment billing with nothing pointing at it. */
  async remove(id: string): Promise<void> {
    const repository = this.appRepository.accessibleBy(this.authService.ability, "delete");

    await this.txService.transaction(async () => {
      const app = await repository.lockById(id);

      if (!app) throw createError(404, "App not found");

      await this.appBuildService.cancelUnfinished(app);
      await this.txService.outsideTransaction(() => this.runtime.remove(app));
      await repository.deleteById(app.id);
    });
  }

  async listBuilds(appId: string): Promise<AppBuildSummary[]> {
    const app = await this.#find(appId, "read");

    return await this.appBuildRepository.findNewestFirstByAppId(app.id, BUILD_HISTORY_LIMIT);
  }

  async getBuild(appId: string, buildId: string): Promise<{ app: AppOutput; build: AppBuildOutput }> {
    const app = await this.#find(appId, "read");

    return { app, build: await this.#findBuild(app, buildId) };
  }

  /** Builds the newest commit of the production branch, which is how an App without push events is updated. */
  async redeploy(appId: string): Promise<{ app: AppOutput; build: AppBuildOutput }> {
    const app = await this.#find(appId, "update");
    const { reference, token } = await this.#readable(app);
    const commit = await this.#latestCommit(reference, app.productionBranch, token);
    await this.runtime.assertCanStartBuild(app);

    return { app, build: await this.appBuildService.queue(app, { trigger: "manual", branch: app.productionBranch, commit }) };
  }

  async rollback(appId: string, buildId: string): Promise<{ app: AppOutput; build: AppBuildOutput }> {
    const app = await this.#find(appId, "update");
    const target = await this.#findBuild(app, buildId);

    if (!target.image || target.status !== "ready") {
      throw createError(409, "Only a deployment that became ready can be rolled back to", { errorCode: "app_build_not_deployable" });
    }

    if (app.productionBuildId === target.id) {
      throw createError(409, "Production already runs this deployment", { errorCode: "app_build_already_live" });
    }

    await this.runtime.assertCanDeploy(app, { image: target.image });

    return { app, build: await this.appBuildService.queueRollback(app, target) };
  }

  async #find(id: string, action: "read" | "update" | "delete"): Promise<AppOutput> {
    const app = await this.appRepository.accessibleBy(this.authService.ability, action).findById(id);

    if (!app) throw createError(404, "App not found");

    return app;
  }

  async #findBuild(app: AppOutput, buildId: string): Promise<AppBuildOutput> {
    const build = await this.appBuildRepository.findById(buildId);

    if (build?.appId !== app.id) throw createError(404, "Deployment not found");

    return build;
  }

  async #viewOf(app: AppOutput, connectedInstallationIds: Set<string>): Promise<AppView> {
    const [latestBuild = null] = await this.appBuildRepository.findNewestFirstByAppId(app.id, 1);

    return { app, latestBuild, repositoryAccess: repositoryAccessOf(app, connectedInstallationIds) };
  }

  async #connectedInstallationIds(): Promise<Set<string>> {
    return new Set((await this.githubInstallationRepository.findConnected()).map(({ id }) => id));
  }

  /** Frameworks are told apart by what a manifest lists, languages by the manifest merely being there, so only the first kind is read. */
  async #detectPreset(reference: RepositoryReference, { branch, ref, rootDirectory }: AppSource, token: string | undefined): Promise<AppPreset> {
    const files = await this.githubService.listFiles(reference, rootDirectory, ref, token);

    if (!files) {
      throw createError(400, `Directory ${rootDirectory} was not found on branch ${branch}`, { errorCode: "app_root_directory_not_found" });
    }

    const present = PRESET_PROBE_FILES.filter(file => files.includes(file));
    const contents = await Promise.all(
      present.map(async file =>
        PRESET_MANIFEST_FILES.includes(file) ? (await this.githubService.readFile(reference, pathIn(rootDirectory, file), ref, token)) ?? "" : ""
      )
    );

    return detectPreset(Object.fromEntries(present.map((file, index) => [file, contents[index]])));
  }

  async #latestCommit(reference: RepositoryReference, branch: string, token: string | undefined): Promise<GithubCommit> {
    const commit = await this.githubService.findCommit(reference, branch, token);

    if (!commit) throw createError(400, `Branch ${branch} was not found in this repository`, { errorCode: "app_branch_not_found" });

    return commit;
  }

  /** Without an installation only what GitHub serves to everyone is readable, so a private repository answers exactly like a missing one. */
  async #readable({ repository: name, githubInstallationId }: RepositorySource): Promise<ReadableRepository> {
    const reference = parseRepositoryReference(name);

    if (!reference) throw createError(400, "Enter a GitHub repository as owner/name or as its github.com address", { errorCode: "app_repository_invalid" });

    const token = githubInstallationId ? await this.#installationTokenFor(githubInstallationId, reference) : undefined;
    const repository = await this.githubService.findRepository(reference, token);

    if (!repository || (repository.isPrivate && !githubInstallationId)) {
      throw createError(404, "Repository not found. A private repository has to be imported through a connected GitHub account.", {
        errorCode: "app_repository_not_found"
      });
    }

    return { reference, repository, token };
  }

  async #installationTokenFor(githubInstallationId: string, reference: RepositoryReference): Promise<string> {
    const installation = await this.githubInstallationRepository.findConnectedById(githubInstallationId);

    if (!installation) throw createError(404, "This GitHub account is not connected to the organization", { errorCode: "github_installation_not_found" });

    return await this.githubService.createInstallationToken(installation.installationId, reference);
  }
}

function pathIn(directory: string | null, file: string): string {
  return directory ? `${directory}/${file}` : file;
}

function repositoryNameOf(fullName: string): string {
  return fullName.slice(fullName.indexOf("/") + 1);
}

function repositoryAccessOf(app: AppOutput, connectedInstallationIds: Set<string>): RepositoryAccess {
  if (!app.githubInstallationId) return "public";

  return connectedInstallationIds.has(app.githubInstallationId) ? "installation" : "disconnected";
}
