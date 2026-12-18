import createError from "http-errors";
import { singleton } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { DeploymentProjectService } from "@src/deployment/services/deployment-project/deployment-project.service";
import type { ConnectGithubInstallationRequest, CreateGithubAuthorizationRequest } from "@src/git-deployment/http-schemas/github.schema";
import {
  type InstallState,
  readInstallationChoice,
  readInstallState,
  signInstallationChoice,
  signInstallState
} from "@src/git-deployment/lib/install-state/install-state";
import {
  type GithubInstallationOutput,
  GithubInstallationRepository
} from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import { type GithubAccountInstallation, type GithubRepository, GithubService } from "@src/git-deployment/services/github/github.service";

const INSTALL_STATE_LIFETIME_MS = 30 * 60 * 1000;
const INSTALLATION_CHOICE_LIFETIME_MS = 10 * 60 * 1000;

type ConnectInput = ConnectGithubInstallationRequest["data"];

export type GithubConnection = { isConfigured: boolean; installations: GithubInstallationOutput[] };
export type ReachableGithubInstallation = GithubAccountInstallation & { connectedId: string | null; choice: string };

/** Links GitHub accounts to an organization. Console keeps which installation belongs to whom and never a GitHub token. */
@singleton()
export class GithubConnectionService {
  constructor(
    private readonly githubInstallationRepository: GithubInstallationRepository,
    private readonly githubService: GithubService,
    private readonly authService: AuthService,
    private readonly executionContextService: ExecutionContextService,
    private readonly deploymentProjectService: DeploymentProjectService
  ) {}

  async get(): Promise<GithubConnection> {
    await this.deploymentProjectService.assertCanImportApp();

    return { isConfigured: !!this.githubService.app, installations: await this.githubInstallationRepository.findConnected() };
  }

  async createInstallUrl(): Promise<string> {
    await this.deploymentProjectService.assertCanImportApp();

    return this.githubService.installUrl(this.#signState());
  }

  async createAuthorizeUrl(): Promise<string> {
    await this.deploymentProjectService.assertCanImportApp();

    return this.githubService.authorizeUrl(this.#signState());
  }

  /** Each installation comes with its own signed choice, so the one the user picks can be connected without asking GitHub again. */
  async listReachableInstallations({ code, state }: CreateGithubAuthorizationRequest["data"]): Promise<ReachableGithubInstallation[]> {
    await this.deploymentProjectService.assertCanImportApp();
    const started = this.#requireStartedHere(readInstallState(this.#stateSecret, state, Date.now()));
    const installations = await this.githubService.findInstallationsOfUser(code);
    const connected = await this.githubInstallationRepository.findConnected();
    const expiresAt = Date.now() + INSTALLATION_CHOICE_LIFETIME_MS;

    return installations.map(installation => ({
      ...installation,
      connectedId: connected.find(row => row.installationId === installation.installationId)?.id ?? null,
      choice: signInstallationChoice(this.#stateSecret, { userId: started.userId, organizationId: started.organizationId, installation, expiresAt })
    }));
  }

  async connect(input: ConnectInput): Promise<GithubInstallationOutput> {
    await this.deploymentProjectService.assertCanImportApp();
    const installation = "choice" in input ? this.#readChoice(input.choice) : await this.#findInstallationOnGithub(input);

    return await this.githubInstallationRepository.connect({ ...installation, userId: this.authService.currentUser.id });
  }

  async listRepositories(id: string): Promise<GithubRepository[]> {
    await this.deploymentProjectService.assertCanImportApp();
    const installation = await this.githubInstallationRepository.findConnectedById(id);

    if (!installation) throw createError(404, "This GitHub account is not connected to the organization", { errorCode: "github_installation_not_found" });

    return await this.githubService.listInstallationRepositories(installation.installationId);
  }

  #signState(): string {
    return signInstallState(this.#stateSecret, {
      userId: this.authService.currentUser.id,
      organizationId: this.#organizationId,
      expiresAt: Date.now() + INSTALL_STATE_LIFETIME_MS
    });
  }

  #readChoice(choice: string): GithubAccountInstallation {
    return this.#requireStartedHere(readInstallationChoice(this.#stateSecret, choice, Date.now())).installation;
  }

  /** An installation id alone proves nothing, since ids are guessable: the caller must come back from GitHub as someone who can read every repository of that installation. */
  async #findInstallationOnGithub({ installationId, code, state }: Exclude<ConnectInput, { choice: string }>): Promise<GithubAccountInstallation> {
    this.#requireStartedHere(readInstallState(this.#stateSecret, state, Date.now()));
    const installations = await this.githubService.findInstallationsOfUser(code);
    const installation = installations.find(reachable => reachable.installationId === installationId);

    if (!installation) {
      throw createError(403, "Your GitHub account cannot read every repository of this installation", { errorCode: "github_installation_forbidden" });
    }

    return installation;
  }

  #requireStartedHere<T extends InstallState>(signed: T | undefined): T {
    if (signed?.userId !== this.authService.currentUser.id || signed.organizationId !== this.#organizationId) {
      throw createError(400, "This GitHub connection was started from another session or has expired. Start connecting again.", {
        errorCode: "github_install_state_invalid"
      });
    }

    return signed;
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
