import { singleton } from "tsyringe";

import { Protected } from "@src/auth/services/auth.service";
import type {
  ConnectGithubInstallationRequest,
  CreateGithubAuthorizationRequest,
  GithubAuthorizationResponse,
  GithubAuthorizeUrlResponse,
  GithubConnectionResponse,
  GithubInstallationResponse,
  GithubInstallUrlResponse,
  ListGithubRepositoriesResponse
} from "@src/git-deployment/http-schemas/github.schema";
import type { GithubInstallationOutput } from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import { GithubConnectionService } from "@src/git-deployment/services/github-connection/github-connection.service";

function toInstallationOutput({ id, accountLogin, accountType }: GithubInstallationOutput) {
  return { id, accountLogin, accountType };
}

@singleton()
export class GithubController {
  constructor(private readonly githubConnectionService: GithubConnectionService) {}

  @Protected([{ action: "read", subject: "App" }])
  async getConnection(): Promise<GithubConnectionResponse> {
    const { isConfigured, installations } = await this.githubConnectionService.get();

    return { data: { isConfigured, installations: installations.map(toInstallationOutput) } };
  }

  @Protected([{ action: "create", subject: "App" }])
  async createInstallUrl(): Promise<GithubInstallUrlResponse> {
    return { data: { url: await this.githubConnectionService.createInstallUrl() } };
  }

  @Protected([{ action: "create", subject: "App" }])
  async createAuthorizeUrl(): Promise<GithubAuthorizeUrlResponse> {
    return { data: { url: await this.githubConnectionService.createAuthorizeUrl() } };
  }

  @Protected([{ action: "create", subject: "App" }])
  async createAuthorization(input: CreateGithubAuthorizationRequest["data"]): Promise<GithubAuthorizationResponse> {
    const installations = await this.githubConnectionService.listReachableInstallations(input);

    return {
      data: {
        installations: installations.map(({ accountLogin, accountType, connectedId, choice }) => ({ accountLogin, accountType, connectedId, choice }))
      }
    };
  }

  @Protected([{ action: "create", subject: "App" }])
  async connect(input: ConnectGithubInstallationRequest["data"]): Promise<GithubInstallationResponse> {
    return { data: toInstallationOutput(await this.githubConnectionService.connect(input)) };
  }

  @Protected([{ action: "read", subject: "App" }])
  async listRepositories(id: string): Promise<ListGithubRepositoriesResponse> {
    const repositories = await this.githubConnectionService.listRepositories(id);

    return { data: repositories.map(({ fullName, isPrivate, defaultBranch }) => ({ name: fullName, isPrivate, defaultBranch })) };
  }
}
