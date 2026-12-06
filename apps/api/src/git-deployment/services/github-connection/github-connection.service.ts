import createError from "http-errors";
import { singleton } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { ConnectGithubInstallationRequest } from "@src/git-deployment/http-schemas/github.schema";
import { readInstallState, signInstallState } from "@src/git-deployment/lib/install-state/install-state";
import {
  type GithubInstallationOutput,
  GithubInstallationRepository
} from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import { type GithubRepository, GithubService } from "@src/git-deployment/services/github/github.service";

const INSTALL_STATE_LIFETIME_MS = 30 * 60 * 1000;

export type GithubConnection = { isConfigured: boolean; installations: GithubInstallationOutput[] };

/** Links GitHub accounts to an organization. Console keeps which installation belongs to whom and never a GitHub token. */
@singleton()
export class GithubConnectionService {
  constructor(
    private readonly githubInstallationRepository: GithubInstallationRepository,
    private readonly githubService: GithubService,
    private readonly authService: AuthService,
    private readonly executionContextService: ExecutionContextService
  ) {}

  async get(): Promise<GithubConnection> {
    return { isConfigured: !!this.githubService.app, installations: await this.githubInstallationRepository.findConnected() };
  }

  createInstallUrl(): string {
    const state = signInstallState(this.#stateSecret, {
      userId: this.authService.currentUser.id,
      organizationId: this.#organizationId,
      expiresAt: Date.now() + INSTALL_STATE_LIFETIME_MS
    });

    return this.githubService.installUrl(state);
  }

  /** An installation id alone proves nothing, since ids are guessable: the caller must come back from GitHub as someone who can reach that installation. */
  async connect({ installationId, code, state }: ConnectGithubInstallationRequest["data"]): Promise<GithubInstallationOutput> {
    const userId = this.authService.currentUser.id;
    const started = readInstallState(this.#stateSecret, state, Date.now());

    if (started?.userId !== userId || started.organizationId !== this.#organizationId) {
      throw createError(400, "This GitHub connection was started from another session or has expired. Start connecting again.", {
        errorCode: "github_install_state_invalid"
      });
    }

    const installation = await this.githubService.findInstallationOfUser(code, installationId);

    if (!installation) {
      throw createError(403, "Your GitHub account cannot manage this installation", { errorCode: "github_installation_forbidden" });
    }

    return await this.githubInstallationRepository.connect({ ...installation, userId });
  }

  async listRepositories(id: string): Promise<GithubRepository[]> {
    const installation = await this.githubInstallationRepository.findConnectedById(id);

    if (!installation) throw createError(404, "This GitHub account is not connected to the organization", { errorCode: "github_installation_not_found" });

    return await this.githubService.listInstallationRepositories(installation.installationId);
  }

  get #stateSecret(): string {
    const secret = this.githubService.app?.clientSecret;

    if (!secret) throw createError(503, "GitHub is not connected to this Console environment", { errorCode: "github_app_not_configured" });

    return secret;
  }

  get #organizationId(): string {
    const organizationId = this.executionContextService.get("ORGANIZATION_CONTEXT")?.organizationId;

    if (!organizationId) throw createError(400, "Choose an organization before connecting GitHub");

    return organizationId;
  }
}
