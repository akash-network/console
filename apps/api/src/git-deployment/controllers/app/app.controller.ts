import { singleton } from "tsyringe";

import { Protected } from "@src/auth/services/auth.service";
import type {
  AppBuildOutputSchema,
  AppBuildResponse,
  AppBuildWithLogsResponse,
  AppOutputSchema,
  AppResponse,
  CreateAppRequest,
  CreateAppResponse,
  InspectAppRepositoryRequest,
  InspectAppRepositoryResponse,
  ListAppBuildsResponse,
  ListAppsResponse
} from "@src/git-deployment/http-schemas/app.schema";
import type { AppOutput } from "@src/git-deployment/repositories/app/app.repository";
import type { AppBuildSummary } from "@src/git-deployment/repositories/app-build/app-build.repository";
import { AppService, type AppView } from "@src/git-deployment/services/app/app.service";

/** A local runtime names its containers, which are not deployments anyone can open in Console. */
const DSEQ = /^\d+$/;

function toBuildOutput(build: AppBuildSummary, app: Pick<AppOutput, "productionBuildId">): AppBuildOutputSchema {
  return {
    id: build.id,
    trigger: build.trigger,
    status: build.status,
    branch: build.branch,
    commitSha: build.commitSha,
    commitMessage: build.commitMessage,
    commitAuthor: build.commitAuthor,
    hasImage: !!build.image,
    isProduction: build.id === app.productionBuildId,
    error: build.error,
    startedAt: build.startedAt?.toISOString() ?? null,
    finishedAt: build.finishedAt?.toISOString() ?? null,
    createdAt: build.createdAt.toISOString()
  };
}

function toAppOutput({ app, latestBuild, repositoryAccess }: AppView): AppOutputSchema {
  return {
    id: app.id,
    projectId: app.projectId,
    name: app.name,
    repository: app.repository,
    repositoryAccess,
    productionBranch: app.productionBranch,
    rootDirectory: app.rootDirectory,
    preset: app.preset,
    port: app.port,
    cpu: app.cpu,
    memory: app.memory,
    storage: app.storage,
    autoDeploy: app.autoDeploy,
    productionUrl: app.productionUrl,
    productionDeploymentId: app.productionDeploymentRef && DSEQ.test(app.productionDeploymentRef) ? app.productionDeploymentRef : null,
    latestBuild: latestBuild && toBuildOutput(latestBuild, app),
    createdAt: app.createdAt.toISOString(),
    updatedAt: app.updatedAt.toISOString()
  };
}

@singleton()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Protected([{ action: "read", subject: "App" }])
  async inspectRepository(input: InspectAppRepositoryRequest["data"]): Promise<InspectAppRepositoryResponse> {
    return { data: await this.appService.inspectRepository(input) };
  }

  @Protected([
    { action: "sign", subject: "UserWallet" },
    { action: "create", subject: "App" }
  ])
  async create(input: CreateAppRequest["data"]): Promise<CreateAppResponse> {
    const created = await this.appService.create(input);

    return { data: { ...toAppOutput(created), readiness: created.readiness } };
  }

  @Protected([{ action: "read", subject: "App" }])
  async list(): Promise<ListAppsResponse> {
    return { data: (await this.appService.list()).map(toAppOutput) };
  }

  @Protected([{ action: "read", subject: "App" }])
  async get(id: string): Promise<AppResponse> {
    return { data: toAppOutput(await this.appService.get(id)) };
  }

  @Protected([
    { action: "sign", subject: "UserWallet" },
    { action: "delete", subject: "App" }
  ])
  async remove(id: string): Promise<void> {
    await this.appService.remove(id);
  }

  @Protected([{ action: "read", subject: "App" }])
  async listBuilds(appId: string): Promise<ListAppBuildsResponse> {
    const { app } = await this.appService.get(appId);

    return { data: (await this.appService.listBuilds(appId)).map(build => toBuildOutput(build, app)) };
  }

  @Protected([{ action: "read", subject: "App" }])
  async getBuild(appId: string, buildId: string): Promise<AppBuildWithLogsResponse> {
    const { app, build } = await this.appService.getBuild(appId, buildId);

    return { data: { ...toBuildOutput(build, app), logs: build.logs } };
  }

  @Protected([
    { action: "sign", subject: "UserWallet" },
    { action: "update", subject: "App" }
  ])
  async redeploy(appId: string): Promise<AppBuildResponse> {
    const { app, build } = await this.appService.redeploy(appId);

    return { data: toBuildOutput(build, app) };
  }

  @Protected([
    { action: "sign", subject: "UserWallet" },
    { action: "update", subject: "App" }
  ])
  async rollback(appId: string, buildId: string): Promise<AppBuildResponse> {
    const { app, build } = await this.appService.rollback(appId, buildId);

    return { data: toBuildOutput(build, app) };
  }
}
