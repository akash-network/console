import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import createError from "http-errors";

import type { AuthService } from "@src/auth/services/auth.service";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { DeploymentProjectService } from "@src/deployment/services/deployment-project/deployment-project.service";
import { readInstallationChoice, readInstallState, signInstallationChoice, signInstallState } from "@src/git-deployment/lib/install-state/install-state";
import type { GithubInstallationRepository } from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import type { GithubService } from "@src/git-deployment/services/github/github.service";
import { GithubConnectionService } from "./github-connection.service";

import { createGithubInstallation, createGithubRepository } from "@test/seeders/git-deployment.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";
import { createUser } from "@test/seeders/user.seeder";

const CLIENT_SECRET = "client-secret";
const NOW = 1_700_000_000_000;
const THIRTY_MINUTES_MS = 30 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;
const ACCOUNT = { installationId: "222", accountLogin: "akash-network", accountType: "Organization" };
const OTHER_ACCOUNT = { installationId: "333", accountLogin: "octocat", accountType: "User" };
const NOT_CONFIGURED = { status: 503, message: "GitHub is not connected to this Console environment", errorCode: "github_app_not_configured" };
const IMPORT_FORBIDDEN = createError(403, "Importing a repository needs write access to a project in this organization", {
  errorCode: "app_import_forbidden"
});
const STATE_INVALID = {
  status: 400,
  message: "This GitHub connection was started from another session or has expired. Start connecting again.",
  errorCode: "github_install_state_invalid"
};

describe(GithubConnectionService.name, () => {
  describe("get", () => {
    it("returns the connected installations of a configured environment", async () => {
      const { service, githubInstallationRepository } = setup({});
      const installations = [createGithubInstallation(), createGithubInstallation()];
      githubInstallationRepository.findConnected.mockResolvedValue(installations);

      expect(await service.get()).toEqual({ isConfigured: true, installations });
    });

    it("returns isConfigured false when the GitHub App is not configured", async () => {
      const { service, githubInstallationRepository } = setup({ isAppConfigured: false });
      githubInstallationRepository.findConnected.mockResolvedValue([]);

      expect(await service.get()).toEqual({ isConfigured: false, installations: [] });
    });
  });

  describe("createInstallUrl", () => {
    it("returns GitHub's install URL with a state naming the user and organization, valid for thirty minutes", async () => {
      const { service, githubService, user, organizationId } = setup({});
      githubService.installUrl.mockReturnValue("https://github.com/apps/akash-console/installations/new?state=signed");

      const url = await service.createInstallUrl();

      expect(url).toBe("https://github.com/apps/akash-console/installations/new?state=signed");
      expect(githubService.installUrl).toHaveBeenCalledTimes(1);
      expect(readInstallState(CLIENT_SECRET, githubService.installUrl.mock.calls[0][0], NOW)).toEqual({
        userId: user.id,
        organizationId,
        expiresAt: NOW + THIRTY_MINUTES_MS
      });
    });

    it("throws a 503 when the GitHub App is not configured", async () => {
      const { service } = setup({ isAppConfigured: false });

      await expect(service.createInstallUrl()).rejects.toMatchObject(NOT_CONFIGURED);
    });

    it("throws a 400 when no organization is active", async () => {
      const { service } = setup({ hasOrganization: false });

      await expect(service.createInstallUrl()).rejects.toMatchObject({ status: 400, message: "Choose an organization before connecting GitHub" });
    });
  });

  describe("createAuthorizeUrl", () => {
    it("returns GitHub's authorize URL with a state naming the user and organization, valid for thirty minutes", async () => {
      const { service, githubService, user, organizationId } = setup({});
      githubService.authorizeUrl.mockReturnValue("https://github.com/login/oauth/authorize?client_id=client-id&state=signed");

      const url = await service.createAuthorizeUrl();

      expect(url).toBe("https://github.com/login/oauth/authorize?client_id=client-id&state=signed");
      expect(githubService.authorizeUrl).toHaveBeenCalledTimes(1);
      expect(readInstallState(CLIENT_SECRET, githubService.authorizeUrl.mock.calls[0][0], NOW)).toEqual({
        userId: user.id,
        organizationId,
        expiresAt: NOW + THIRTY_MINUTES_MS
      });
    });

    it("throws a 503 when the GitHub App is not configured", async () => {
      const { service } = setup({ isAppConfigured: false });

      await expect(service.createAuthorizeUrl()).rejects.toMatchObject(NOT_CONFIGURED);
    });
  });

  describe("listReachableInstallations", () => {
    it("returns each installation the user reaches with the connected row and a choice valid for ten minutes", async () => {
      const { service, githubService, githubInstallationRepository, user, organizationId, signState } = setup({});
      const connected = createGithubInstallation({ installationId: OTHER_ACCOUNT.installationId });
      githubService.findInstallationsOfUser.mockResolvedValue([ACCOUNT, OTHER_ACCOUNT]);
      githubInstallationRepository.findConnected.mockResolvedValue([createGithubInstallation({ installationId: "999" }), connected]);

      const installations = await service.listReachableInstallations({ code: "oauth-code", state: signState({}) });

      expect(githubService.findInstallationsOfUser).toHaveBeenCalledWith("oauth-code");
      expect(installations).toEqual([
        { ...ACCOUNT, connectedId: null, choice: expect.any(String) },
        { ...OTHER_ACCOUNT, connectedId: connected.id, choice: expect.any(String) }
      ]);
      expect(installations.map(({ choice }) => readInstallationChoice(CLIENT_SECRET, choice, NOW))).toEqual([
        { userId: user.id, organizationId, installation: ACCOUNT, expiresAt: NOW + TEN_MINUTES_MS },
        { userId: user.id, organizationId, installation: OTHER_ACCOUNT, expiresAt: NOW + TEN_MINUTES_MS }
      ]);
    });

    it("returns no installation when the user reaches none", async () => {
      const { service, githubService, githubInstallationRepository, signState } = setup({});
      githubService.findInstallationsOfUser.mockResolvedValue([]);
      githubInstallationRepository.findConnected.mockResolvedValue([createGithubInstallation()]);

      expect(await service.listReachableInstallations({ code: "oauth-code", state: signState({}) })).toEqual([]);
    });

    it("throws a 400 without calling GitHub for a state started by another user", async () => {
      const { service, githubService, signState } = setup({});

      await expect(service.listReachableInstallations({ code: "oauth-code", state: signState({ userId: "another-user" }) })).rejects.toMatchObject(
        STATE_INVALID
      );
      expect(githubService.findInstallationsOfUser).not.toHaveBeenCalled();
    });

    it("throws a 400 for a state started in another organization", async () => {
      const { service, signState } = setup({});

      await expect(
        service.listReachableInstallations({ code: "oauth-code", state: signState({ organizationId: "another-organization" }) })
      ).rejects.toMatchObject(STATE_INVALID);
    });

    it("throws a 400 for an installation choice sent as the state", async () => {
      const { service, signChoice } = setup({});

      await expect(service.listReachableInstallations({ code: "oauth-code", state: signChoice({}) })).rejects.toMatchObject(STATE_INVALID);
    });
  });

  describe("connect", () => {
    it("connects the installation the user reaches on GitHub, attributed to that user", async () => {
      const { service, githubService, githubInstallationRepository, user, signState } = setup({});
      const connected = createGithubInstallation({ ...ACCOUNT, userId: user.id });
      githubService.findInstallationsOfUser.mockResolvedValue([OTHER_ACCOUNT, ACCOUNT]);
      githubInstallationRepository.connect.mockResolvedValue(connected);

      const installation = await service.connect({ installationId: "222", code: "oauth-code", state: signState({}) });

      expect(installation).toBe(connected);
      expect(githubService.findInstallationsOfUser).toHaveBeenCalledWith("oauth-code");
      expect(githubInstallationRepository.connect).toHaveBeenCalledWith({ ...ACCOUNT, userId: user.id });
    });

    it("connects the installation of a choice without calling GitHub, attributed to the current user", async () => {
      const { service, githubService, githubInstallationRepository, user, signChoice } = setup({});
      const connected = createGithubInstallation({ ...ACCOUNT, userId: user.id });
      githubInstallationRepository.connect.mockResolvedValue(connected);

      const installation = await service.connect({ choice: signChoice({}) });

      expect(installation).toBe(connected);
      expect(githubService.findInstallationsOfUser).not.toHaveBeenCalled();
      expect(githubInstallationRepository.connect).toHaveBeenCalledWith({ ...ACCOUNT, userId: user.id });
    });

    it.each([
      { made: "by another user", overrides: { userId: "another-user" } },
      { made: "in another organization", overrides: { organizationId: "another-organization" } },
      { made: "more than ten minutes ago", overrides: { expiresAt: NOW } }
    ])("throws a 400 for a choice made $made", async ({ overrides }) => {
      const { service, githubInstallationRepository, signChoice } = setup({});

      await expect(service.connect({ choice: signChoice(overrides) })).rejects.toMatchObject(STATE_INVALID);
      expect(githubInstallationRepository.connect).not.toHaveBeenCalled();
    });

    it("throws a 400 for an install state sent as a choice", async () => {
      const { service, signState } = setup({});

      await expect(service.connect({ choice: signState({}) })).rejects.toMatchObject(STATE_INVALID);
    });

    it("throws a 503 for a choice when the GitHub App is not configured", async () => {
      const { service } = setup({ isAppConfigured: false });

      await expect(service.connect({ choice: "payload.signature" })).rejects.toMatchObject(NOT_CONFIGURED);
    });

    it("throws a 400 for a state started by another user", async () => {
      const { service, githubService, signState } = setup({});

      await expect(service.connect({ installationId: "222", code: "oauth-code", state: signState({ userId: "another-user" }) })).rejects.toMatchObject(
        STATE_INVALID
      );
      expect(githubService.findInstallationsOfUser).not.toHaveBeenCalled();
    });

    it("throws a 400 for a state started in another organization", async () => {
      const { service, signState } = setup({});

      await expect(
        service.connect({ installationId: "222", code: "oauth-code", state: signState({ organizationId: "another-organization" }) })
      ).rejects.toMatchObject(STATE_INVALID);
    });

    it("throws a 400 for an expired state", async () => {
      const { service, signState } = setup({});

      await expect(service.connect({ installationId: "222", code: "oauth-code", state: signState({ expiresAt: NOW }) })).rejects.toMatchObject(STATE_INVALID);
    });

    it("throws a 400 for a state that is not signed by Console", async () => {
      const { service } = setup({});

      await expect(service.connect({ installationId: "222", code: "oauth-code", state: "forged.state" })).rejects.toMatchObject(STATE_INVALID);
    });

    it("throws a 403 when the user cannot reach the installation on GitHub", async () => {
      const { service, githubService, githubInstallationRepository, signState } = setup({});
      githubService.findInstallationsOfUser.mockResolvedValue([OTHER_ACCOUNT]);

      await expect(service.connect({ installationId: "222", code: "oauth-code", state: signState({}) })).rejects.toMatchObject({
        status: 403,
        message: "Your GitHub account cannot read every repository of this installation",
        errorCode: "github_installation_forbidden"
      });
      expect(githubInstallationRepository.connect).not.toHaveBeenCalled();
    });

    it("throws a 503 when the GitHub App is not configured", async () => {
      const { service } = setup({ isAppConfigured: false });

      await expect(service.connect({ installationId: "222", code: "oauth-code", state: "payload.signature" })).rejects.toMatchObject(NOT_CONFIGURED);
    });

    it("throws a 400 when no organization is active", async () => {
      const { service, signState } = setup({ hasOrganization: false });

      await expect(service.connect({ installationId: "222", code: "oauth-code", state: signState({}) })).rejects.toMatchObject({
        status: 400,
        message: "Choose an organization before connecting GitHub"
      });
    });
  });

  describe("listRepositories", () => {
    it("returns the repositories of a connected installation", async () => {
      const { service, githubService, githubInstallationRepository } = setup({});
      const installation = createGithubInstallation({ installationId: "222" });
      const repositories = [createGithubRepository(), createGithubRepository({ isPrivate: true })];
      githubInstallationRepository.findConnectedById.mockResolvedValue(installation);
      githubService.listInstallationRepositories.mockResolvedValue(repositories);

      expect(await service.listRepositories(installation.id)).toBe(repositories);
      expect(githubInstallationRepository.findConnectedById).toHaveBeenCalledWith(installation.id);
      expect(githubService.listInstallationRepositories).toHaveBeenCalledWith("222");
    });

    it("throws a 404 for an installation not connected to the organization", async () => {
      const { service, githubService, githubInstallationRepository } = setup({});
      githubInstallationRepository.findConnectedById.mockResolvedValue(undefined);

      await expect(service.listRepositories("4c6d0f8e-5a3b-4f8e-9d2c-1b7a6e5f4d3c")).rejects.toMatchObject({
        status: 404,
        message: "This GitHub account is not connected to the organization",
        errorCode: "github_installation_not_found"
      });
      expect(githubService.listInstallationRepositories).not.toHaveBeenCalled();
    });
  });

  describe("when the caller cannot import an App into any project", () => {
    it("refuses to list the connected installations", async () => {
      const { service, githubInstallationRepository } = setup({ canImportApp: false });

      await expect(service.get()).rejects.toBe(IMPORT_FORBIDDEN);
      expect(githubInstallationRepository.findConnected).not.toHaveBeenCalled();
    });

    it("refuses to create an install URL", async () => {
      const { service, githubService } = setup({ canImportApp: false });

      await expect(service.createInstallUrl()).rejects.toBe(IMPORT_FORBIDDEN);
      expect(githubService.installUrl).not.toHaveBeenCalled();
    });

    it("refuses to create an authorize URL", async () => {
      const { service, githubService } = setup({ canImportApp: false });

      await expect(service.createAuthorizeUrl()).rejects.toBe(IMPORT_FORBIDDEN);
      expect(githubService.authorizeUrl).not.toHaveBeenCalled();
    });

    it("refuses to list reachable installations without calling GitHub", async () => {
      const { service, githubService, signState } = setup({ canImportApp: false });

      await expect(service.listReachableInstallations({ code: "oauth-code", state: signState({}) })).rejects.toBe(IMPORT_FORBIDDEN);
      expect(githubService.findInstallationsOfUser).not.toHaveBeenCalled();
    });

    it("refuses to connect an installation", async () => {
      const { service, githubInstallationRepository, signChoice } = setup({ canImportApp: false });

      await expect(service.connect({ choice: signChoice({}) })).rejects.toBe(IMPORT_FORBIDDEN);
      expect(githubInstallationRepository.connect).not.toHaveBeenCalled();
    });

    it("refuses to list repositories without minting an installation token", async () => {
      const { service, githubService, githubInstallationRepository } = setup({ canImportApp: false });

      await expect(service.listRepositories(createGithubInstallation().id)).rejects.toBe(IMPORT_FORBIDDEN);
      expect(githubInstallationRepository.findConnectedById).not.toHaveBeenCalled();
      expect(githubService.listInstallationRepositories).not.toHaveBeenCalled();
    });
  });

  function setup(input: { isAppConfigured?: boolean; hasOrganization?: boolean; canImportApp?: boolean }) {
    const user = createUser();
    const organizationContext = createOrganizationContext();
    const githubInstallationRepository = mock<GithubInstallationRepository>();
    const githubService = mock<GithubService>({
      app:
        input.isAppConfigured === false
          ? undefined
          : {
              appId: "12345",
              slug: "akash-console",
              privateKey: "private-key",
              clientId: "client-id",
              clientSecret: CLIENT_SECRET,
              webhookSecret: "webhook-secret"
            }
    });
    const authService = mock<AuthService>({ currentUser: user });
    const executionContextService = mock<ExecutionContextService>();
    executionContextService.get.calledWith("ORGANIZATION_CONTEXT").mockReturnValue(input.hasOrganization === false ? undefined : organizationContext);
    const dateNow = vi.spyOn(Date, "now").mockReturnValue(NOW);
    onTestFinished(() => dateNow.mockRestore());
    const signState = (overrides: { userId?: string; organizationId?: string; expiresAt?: number }) =>
      signInstallState(CLIENT_SECRET, { userId: user.id, organizationId: organizationContext.organizationId, expiresAt: NOW + 1, ...overrides });
    const signChoice = (overrides: { userId?: string; organizationId?: string; expiresAt?: number }) =>
      signInstallationChoice(CLIENT_SECRET, {
        userId: user.id,
        organizationId: organizationContext.organizationId,
        installation: ACCOUNT,
        expiresAt: NOW + 1,
        ...overrides
      });
    const deploymentProjectService = mock<DeploymentProjectService>();
    deploymentProjectService.assertCanImportApp.mockImplementation(async () => {
      if (input.canImportApp === false) throw IMPORT_FORBIDDEN;
    });
    const service = new GithubConnectionService(githubInstallationRepository, githubService, authService, executionContextService, deploymentProjectService);

    return {
      service,
      githubInstallationRepository,
      githubService,
      authService,
      executionContextService,
      user,
      organizationId: organizationContext.organizationId,
      signState,
      signChoice
    };
  }
});
