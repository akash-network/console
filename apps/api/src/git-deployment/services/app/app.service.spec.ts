import { mock } from "@akashnetwork/dev-config/test/mock";
import { createMongoAbility } from "@casl/ability";
import { faker } from "@faker-js/faker";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import createError from "http-errors";

import type { AuthService } from "@src/auth/services/auth.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { TxService } from "@src/core/services/tx/tx.service";
import type { DeploymentProjectService } from "@src/deployment/services/deployment-project/deployment-project.service";
import { envSchema } from "@src/git-deployment/config/env.config";
import type { CreateAppRequest } from "@src/git-deployment/http-schemas/app.schema";
import type { AppOutput, AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import type { AppBuildOutput, AppBuildRepository } from "@src/git-deployment/repositories/app-build/app-build.repository";
import type {
  GithubInstallationOutput,
  GithubInstallationRepository
} from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import type { AppBuildService } from "@src/git-deployment/services/app-build/app-build.service";
import type { AppRuntime } from "@src/git-deployment/services/app-runtime/app-runtime";
import { GithubService } from "@src/git-deployment/services/github/github.service";
import type { GithubSharedTokenBudget } from "@src/git-deployment/services/github-shared-token-budget/github-shared-token-budget.service";
import type { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { AppService } from "./app.service";

import { createApp, createAppBuild, createGithubCommit, createGithubInstallation, createGithubRepository } from "@test/seeders/git-deployment.seeder";
import { createOrganization } from "@test/seeders/organization.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";
import { createUser } from "@test/seeders/user.seeder";

const PROBE_CONTENTS: Record<string, string> = {
  "requirements.txt": "flask==3.0\n",
  Procfile: "worker: celery -A tasks worker\nbeat: celery -A tasks beat\n",
  ".gitattributes": "*.onnx filter=lfs diff=lfs merge=lfs -text\n"
};

const GITHUB_API_URL = "https://github-api.example.com";
const REPOSITORY_NOT_FOUND = "Repository not found. A private repository has to be imported through a connected GitHub account.";

describe(AppService.name, () => {
  describe("inspectRepository", () => {
    it("reads nothing from GitHub for a caller who cannot import an App into any project", async () => {
      const installation = createGithubInstallation();
      const { service, githubService, githubInstallationRepository, deploymentProjectService } = setup({ connectedInstallations: [installation] });
      const refusal = createError(403, "Importing a repository needs write access to a project in this organization", { errorCode: "app_import_forbidden" });
      deploymentProjectService.assertCanImportApp.mockRejectedValue(refusal);

      await expect(service.inspectRepository({ repository: "acme/private-api", githubInstallationId: installation.id })).rejects.toBe(refusal);

      expect(githubInstallationRepository.findConnectedById).not.toHaveBeenCalled();
      expect(githubService.createInstallationToken).not.toHaveBeenCalled();
      expect(githubService.findRepository).not.toHaveBeenCalled();
    });

    it("reads a public repository with what GitHub serves to everyone and suggests its name", async () => {
      const { service, githubService, githubInstallationRepository } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/web-shop", defaultBranch: "trunk", isPrivate: false }));
      githubService.listBranches.mockResolvedValue(["trunk", "next"]);
      githubService.listFiles.mockResolvedValue(["package.json", "package-lock.json", "README.md"]);
      githubService.readFile.mockResolvedValue(JSON.stringify({ dependencies: { next: "15.0.0" }, scripts: { start: "next start" } }));

      const inspection = await service.inspectRepository({ repository: "https://github.com/acme/web-shop" });

      const reference = { owner: "acme", name: "web-shop" };
      expect(inspection).toEqual({
        repository: "acme/web-shop",
        isPrivate: false,
        defaultBranch: "trunk",
        branches: ["trunk", "next"],
        preset: { id: "nextjs", label: "Next.js" },
        readiness: [],
        suggestedName: "web-shop"
      });
      expect(githubInstallationRepository.findConnectedById).not.toHaveBeenCalled();
      expect(githubService.findRepository).toHaveBeenCalledWith(reference, undefined);
      expect(githubService.listBranches).toHaveBeenCalledWith(reference, undefined);
      expect(githubService.listFiles).toHaveBeenCalledWith(reference, null, "trunk", undefined);
      expect(githubService.readFile).toHaveBeenCalledWith(reference, "package.json", "trunk", undefined);
    });

    it("suggests the name GitHub has now for a repository renamed since the address was copied", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "heroku/nodejs-getting-started", isPrivate: false }));
      githubService.listBranches.mockResolvedValue(["main"]);
      githubService.listFiles.mockResolvedValue([]);

      const inspection = await service.inspectRepository({ repository: "https://github.com/heroku/node-js-getting-started" });

      expect(inspection).toMatchObject({ repository: "heroku/nodejs-getting-started", suggestedName: "nodejs-getting-started" });
    });

    it("reads a private repository with a token of the connected installation", async () => {
      const installation = createGithubInstallation();
      const { service, githubService, githubInstallationRepository } = setup({ connectedInstallations: [installation] });
      githubService.createInstallationToken.mockResolvedValue("ghs_installation_token");
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/private-api", isPrivate: true }));
      githubService.listBranches.mockResolvedValue(["main"]);

      const inspection = await service.inspectRepository({ repository: "acme/private-api", githubInstallationId: installation.id });

      const reference = { owner: "acme", name: "private-api" };
      expect(inspection).toMatchObject({ repository: "acme/private-api", isPrivate: true });
      expect(githubInstallationRepository.findConnectedById).toHaveBeenCalledWith(installation.id);
      expect(githubService.createInstallationToken).toHaveBeenCalledWith(installation.installationId, reference);
      expect(githubService.findRepository).toHaveBeenCalledWith(reference, "ghs_installation_token");
      expect(githubService.listBranches).toHaveBeenCalledWith(reference, "ghs_installation_token");
      expect(githubService.listFiles).toHaveBeenCalledWith(reference, null, "main", "ghs_installation_token");
    });

    it("rejects a repository name that is neither owner/name nor a github.com address", async () => {
      const { service, githubService } = setup();

      await expect(service.inspectRepository({ repository: "https://gitlab.com/acme/web-shop" })).rejects.toMatchObject({
        status: 400,
        message: "Enter a GitHub repository as owner/name or as its github.com address",
        errorCode: "app_repository_invalid"
      });
      expect(githubService.findRepository).not.toHaveBeenCalled();
    });

    it("rejects an installation that is not connected to the organization", async () => {
      const { service, githubService } = setup({ connectedInstallations: [] });

      await expect(service.inspectRepository({ repository: "acme/web-shop", githubInstallationId: faker.string.uuid() })).rejects.toMatchObject({
        status: 404,
        message: "This GitHub account is not connected to the organization",
        errorCode: "github_installation_not_found"
      });
      expect(githubService.createInstallationToken).not.toHaveBeenCalled();
      expect(githubService.findRepository).not.toHaveBeenCalled();
    });

    it("answers a repository GitHub does not know as not found", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(undefined);

      await expect(service.inspectRepository({ repository: "acme/missing" })).rejects.toMatchObject({
        status: 404,
        message: REPOSITORY_NOT_FOUND,
        errorCode: "app_repository_not_found"
      });
      expect(githubService.listBranches).not.toHaveBeenCalled();
    });

    it("answers a private repository read without an installation exactly like a missing one", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ isPrivate: true }));

      await expect(service.inspectRepository({ repository: "acme/private-api" })).rejects.toMatchObject({
        status: 404,
        message: REPOSITORY_NOT_FOUND,
        errorCode: "app_repository_not_found"
      });
    });

    it("reads only the manifests that tell frameworks apart", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/api", defaultBranch: "main" }));
      githubService.listFiles.mockResolvedValue(["go.mod", "requirements.txt", "README.md", "Dockerfile"]);
      githubService.readFile.mockResolvedValue("fastapi==0.110.0\nuvicorn\n");

      const inspection = await service.inspectRepository({ repository: "acme/api" });

      expect(inspection.preset).toEqual({ id: "fastapi", label: "FastAPI" });
      expect(githubService.readFile).toHaveBeenCalledTimes(1);
      expect(githubService.readFile).toHaveBeenCalledWith({ owner: "acme", name: "api" }, "requirements.txt", "main", undefined);
    });

    it("treats a manifest that cannot be read as empty", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.listFiles.mockResolvedValue(["package.json", "go.mod"]);
      githubService.readFile.mockResolvedValue(undefined);

      const inspection = await service.inspectRepository({ repository: "acme/web-shop" });

      expect(inspection.preset).toEqual({ id: "node", label: "Node.js" });
    });

    it("detects the framework of the root directory of a monorepo from the manifests in that directory", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/monorepo", defaultBranch: "main" }));
      githubService.listFiles.mockResolvedValue(["package.json", "README.md"]);
      githubService.readFile.mockResolvedValue(JSON.stringify({ dependencies: { astro: "5.0.0" } }));

      const inspection = await service.inspectRepository({ repository: "acme/monorepo", rootDirectory: "apps/web" });

      const reference = { owner: "acme", name: "monorepo" };
      expect(inspection.preset).toEqual({ id: "astro", label: "Astro" });
      expect(githubService.listFiles).toHaveBeenCalledWith(reference, "apps/web", "main", undefined);
      expect(githubService.readFile).toHaveBeenCalledWith(reference, "apps/web/package.json", "main", undefined);
    });

    it("refuses a root directory the default branch does not have", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/monorepo", defaultBranch: "main" }));
      githubService.listFiles.mockResolvedValue(undefined);

      await expect(service.inspectRepository({ repository: "acme/monorepo", rootDirectory: "apps/missing" })).rejects.toMatchObject({
        status: 400,
        message: "Directory apps/missing was not found on branch main",
        errorCode: "app_root_directory_not_found"
      });
    });

    it("reads the Procfile and .gitattributes of the root and warns about what will go wrong", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/api", defaultBranch: "main" }));
      githubService.listFiles.mockResolvedValue(["requirements.txt", "Procfile", ".gitattributes", "app.py"]);
      githubService.readFile.mockImplementation(async (_, path) => PROBE_CONTENTS[path]);

      const inspection = await service.inspectRepository({ repository: "acme/api" });

      expect(inspection.preset).toEqual({ id: "flask", label: "Flask" });
      expect(inspection.readiness.map(({ code, severity }) => [code, severity])).toEqual([
        ["python_no_procfile", "warning"],
        ["lfs_files", "warning"]
      ]);
      expect(githubService.readFile.mock.calls.map(([, path]) => path).sort()).toEqual([".gitattributes", "Procfile", "requirements.txt"]);
      expect(githubService.listFiles).toHaveBeenCalledTimes(1);
    });

    it("reads the .gitmodules and .gitattributes at the top of a monorepo, where Git looks for them", async () => {
      const { service, githubService } = setup();
      const reference = { owner: "acme", name: "monorepo" };
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/monorepo", defaultBranch: "main" }));
      githubService.listFiles.mockImplementation(async (_, directory) =>
        directory === "apps/api" ? ["go.mod", ".gitattributes"] : [".gitmodules", ".gitattributes", "package.json"]
      );
      githubService.readFile.mockImplementation(async (_, path) =>
        path === ".gitmodules" ? '[submodule "x"]\n\turl = git@github.com:acme/x.git\n' : "* text=auto"
      );

      const inspection = await service.inspectRepository({ repository: "acme/monorepo", rootDirectory: "apps/api" });

      expect(inspection.readiness.map(({ code, severity }) => [code, severity])).toEqual([["submodules", "warning"]]);
      expect(githubService.listFiles).toHaveBeenCalledWith(reference, null, "main", undefined);
      expect(githubService.readFile.mock.calls.map(([, path]) => path).sort()).toEqual([".gitattributes", ".gitmodules", "apps/api/.gitattributes"]);
    });

    it("still previews a repository whose files only readiness reads fail to load", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.listFiles.mockImplementation(async (_, directory) => {
        if (!directory) throw createError(502, "GitHub is unavailable");

        return ["requirements.txt", "Procfile", ".gitattributes", "app.py"];
      });
      githubService.readFile.mockImplementation(async (_, path) => {
        if (path === "apps/api/requirements.txt") return "flask==3.0\n";

        throw createError(502, "GitHub is unavailable");
      });

      const inspection = await service.inspectRepository({ repository: "acme/web-shop", rootDirectory: "apps/api" });

      expect(inspection.preset).toEqual({ id: "flask", label: "Flask" });
      expect(inspection.readiness).toEqual([]);
    });

    it("fails a preview whose preset files fail to load", async () => {
      const { service, githubService } = setup();
      const failure = createError(502, "GitHub is unavailable");
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.listFiles.mockResolvedValue(["requirements.txt", "Procfile"]);
      githubService.readFile.mockImplementation(async (_, path) => {
        if (path === "requirements.txt") throw failure;

        return "web: gunicorn app:app\n";
      });

      await expect(service.inspectRepository({ repository: "acme/web-shop" })).rejects.toBe(failure);
    });

    it("finds LFS from the .gitattributes at the top of a monorepo", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.listFiles.mockImplementation(async (_, directory) => (directory ? ["go.mod", ".gitattributes"] : [".gitattributes"]));
      githubService.readFile.mockImplementation(async (_, path) => (path === ".gitattributes" ? "*.bin filter=lfs" : undefined));

      const inspection = await service.inspectRepository({ repository: "acme/web-shop", rootDirectory: "apps/api" });

      expect(inspection.readiness.map(({ code }) => code)).toEqual(["lfs_files"]);
    });

    it("notes submodules whose .gitmodules could not be read", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.listFiles.mockResolvedValue(["go.mod", ".gitmodules"]);
      githubService.readFile.mockResolvedValue(undefined);

      const inspection = await service.inspectRepository({ repository: "acme/web-shop" });

      expect(inspection.readiness.map(({ code, severity }) => [code, severity])).toEqual([["submodules", "info"]]);
    });

    it("finds no LFS or submodules in a monorepo whose top could not be listed", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.listFiles.mockImplementation(async (_, directory) => (directory ? ["go.mod"] : undefined));

      const inspection = await service.inspectRepository({ repository: "acme/web-shop", rootDirectory: "apps/api" });

      expect(inspection.readiness).toEqual([]);
      expect(githubService.readFile).not.toHaveBeenCalled();
    });

    it("leaves the preset to the build and says the build will fail for a repository without any known file", async () => {
      const { service, githubService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.listFiles.mockResolvedValue(["README.md", "index.html"]);

      const inspection = await service.inspectRepository({ repository: "acme/static-site" });

      expect(inspection.preset).toEqual({ id: "buildpacks", label: "Other (detected at build time)" });
      expect(inspection.readiness.map(({ code, severity }) => [code, severity])).toEqual([["no_buildpack", "error"]]);
      expect(githubService.readFile).not.toHaveBeenCalled();
    });

    it("answers a repeated preview of a public repository without spending Console's GitHub token again", async () => {
      const { pageRequests, githubService } = setupGithubServiceWithSharedToken({
        "/repos/acme/web-shop": { id: 7, full_name: "acme/web-shop", default_branch: "main", private: false },
        "/repos/acme/web-shop/branches": [{ name: "main" }],
        "/repos/acme/web-shop/contents": [{ name: "package.json", type: "file" }],
        "/repos/acme/web-shop/contents/package.json": { dependencies: { next: "15.0.0" }, scripts: { start: "next start" } }
      });
      const { service } = setup({ githubService });

      const first = await service.inspectRepository({ repository: "acme/web-shop" });
      const requestsForFirstPreview = pageRequests();
      const second = await service.inspectRepository({ repository: "acme/web-shop" });

      expect(second).toEqual(first);
      expect(requestsForFirstPreview).toEqual(4);
      expect(pageRequests()).toEqual(requestsForFirstPreview);
    });
  });

  describe("create", () => {
    it("checks that the caller can fund the first build in the filing project before the transaction that files the app", async () => {
      const projectId = faker.string.uuid();
      const { service, githubService, appRepository, appBuildService, deploymentProjectService, txService, runtime, user, organization } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/web-shop" }));
      githubService.findCommit.mockResolvedValue(createGithubCommit());
      deploymentProjectService.resolveFilingProject.mockResolvedValue(projectId);
      const app = createApp();
      appRepository.create.mockResolvedValue(app);
      appBuildService.queue.mockResolvedValue(createAppBuild({ appId: app.id }));

      await service.create(createInput({ repository: "acme/web-shop" }));

      expect(runtime.assertCanStartBuild).toHaveBeenCalledWith({ userId: user.id, organizationId: organization.id, projectId });
      expect(runtime.assertCanStartBuild.mock.invocationCallOrder[0]).toBeLessThan(txService.transaction.mock.invocationCallOrder[0]);
    });

    it("checks the first build in no project when the app is filed in none", async () => {
      const { service, githubService, appRepository, appBuildService, deploymentProjectService, runtime } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/web-shop" }));
      githubService.findCommit.mockResolvedValue(createGithubCommit());
      deploymentProjectService.resolveFilingProject.mockResolvedValue(undefined);
      const app = createApp();
      appRepository.create.mockResolvedValue(app);
      appBuildService.queue.mockResolvedValue(createAppBuild({ appId: app.id }));

      await service.create(createInput({ repository: "acme/web-shop" }));

      expect(runtime.assertCanStartBuild).toHaveBeenCalledWith(expect.objectContaining({ projectId: null }));
    });

    it("files no app and queues no build when the owner cannot fund it", async () => {
      const { service, githubService, appRepository, appBuildService, runtime, txService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/web-shop" }));
      githubService.findCommit.mockResolvedValue(createGithubCommit());
      appRepository.create.mockResolvedValue(createApp());
      const refusal = createError(402, "Not enough balance to cover the deployment deposit.", { errorCode: "insufficient_balance" });
      runtime.assertCanStartBuild.mockRejectedValue(refusal);

      await expect(service.create(createInput({ repository: "acme/web-shop" }))).rejects.toBe(refusal);

      expect(txService.transaction).not.toHaveBeenCalled();
      expect(appRepository.create).not.toHaveBeenCalled();
      expect(appBuildService.queue).not.toHaveBeenCalled();
    });

    it("holds the organization before filing the app, so a team being deleted cannot miss it", async () => {
      const { service, githubService, appRepository, appBuildService, organization, organizationRepository } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/web-shop" }));
      githubService.findCommit.mockResolvedValue(createGithubCommit());
      const app = createApp();
      appRepository.create.mockResolvedValue(app);
      appBuildService.queue.mockResolvedValue(createAppBuild({ appId: app.id }));

      await service.create(createInput({ repository: "acme/web-shop" }));

      expect(organizationRepository.findOneByAndLock).toHaveBeenCalledWith({ id: organization.id, deletedAt: null }, { strength: "no key update" });
      expect(organizationRepository.findOneByAndLock.mock.invocationCallOrder[0]).toBeLessThan(appRepository.create.mock.invocationCallOrder[0]);
    });

    it("reads nothing from GitHub when the caller cannot file an App into the project", async () => {
      const installation = createGithubInstallation();
      const projectId = faker.string.uuid();
      const { service, githubService, githubInstallationRepository, deploymentProjectService, appRepository } = setup({
        connectedInstallations: [installation]
      });
      const refusal = createError(404, "Project not found");
      deploymentProjectService.resolveFilingProject.mockRejectedValue(refusal);

      await expect(service.create(createInput({ repository: "acme/private-api", githubInstallationId: installation.id, projectId }))).rejects.toBe(refusal);

      expect(deploymentProjectService.resolveFilingProject).toHaveBeenCalledWith(projectId, "App");
      expect(githubInstallationRepository.findConnectedById).not.toHaveBeenCalled();
      expect(githubService.createInstallationToken).not.toHaveBeenCalled();
      expect(githubService.findRepository).not.toHaveBeenCalled();
      expect(appRepository.create).not.toHaveBeenCalled();
    });

    it("reads nothing from GitHub when no organization is active", async () => {
      const { service, githubService, deploymentProjectService } = setup({ organization: "unknown" });

      await expect(service.create(createInput({ repository: "acme/web-shop" }))).rejects.toMatchObject({ status: 404, message: "Organization not found" });

      expect(deploymentProjectService.resolveFilingProject).not.toHaveBeenCalled();
      expect(githubService.findRepository).not.toHaveBeenCalled();
    });

    it.each(["deleted", "unknown"] as const)("files nothing when the organization is %s", async organization => {
      const { service, githubService, appRepository, appBuildService } = setup({ organization });
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/web-shop" }));
      githubService.findCommit.mockResolvedValue(createGithubCommit());

      await expect(service.create(createInput({ repository: "acme/web-shop" }))).rejects.toMatchObject({ status: 404, message: "Organization not found" });

      expect(appRepository.create).not.toHaveBeenCalled();
      expect(appBuildService.queue).not.toHaveBeenCalled();
    });

    it("creates the app on the default branch from what GitHub reports and queues its first build", async () => {
      const installation = createGithubInstallation();
      const projectId = faker.string.uuid();
      const commit = createGithubCommit();
      const { service, githubService, appRepository, appBuildService, deploymentProjectService, txService, ability, user } = setup({
        connectedInstallations: [installation]
      });
      githubService.createInstallationToken.mockResolvedValue("ghs_installation_token");
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/web-shop", defaultBranch: "trunk", isPrivate: true }));
      githubService.findCommit.mockResolvedValue(commit);
      githubService.listFiles.mockResolvedValue(["package.json"]);
      githubService.readFile.mockResolvedValue(JSON.stringify({ devDependencies: { vite: "6.0.0" } }));
      deploymentProjectService.resolveFilingProject.mockResolvedValue(projectId);
      const app = createApp({ githubInstallationId: installation.id });
      appRepository.create.mockResolvedValue(app);
      const latestBuild = createAppBuild({ appId: app.id, trigger: "import" });
      appBuildService.queue.mockResolvedValue(latestBuild);

      const view = await service.create(
        createInput({
          name: "Web shop",
          repository: "ACME/web-shop",
          githubInstallationId: installation.id,
          projectId,
          port: 3000,
          env: { API_URL: "https://api.example.com" }
        })
      );

      const reference = { owner: "ACME", name: "web-shop" };
      expect(view).toEqual({
        app,
        latestBuild,
        repositoryAccess: "installation",
        readiness: [expect.objectContaining({ code: "node_no_lockfile" }), expect.objectContaining({ code: "node_no_start" })]
      });
      expect(githubService.findCommit).toHaveBeenCalledWith(reference, "trunk", "ghs_installation_token");
      expect(githubService.listFiles).toHaveBeenCalledWith(reference, null, commit.sha, "ghs_installation_token");
      expect(githubService.readFile).toHaveBeenCalledWith(reference, "package.json", commit.sha, "ghs_installation_token");
      expect(deploymentProjectService.resolveFilingProject).toHaveBeenCalledWith(projectId, "App");
      expect(txService.transaction).toHaveBeenCalledTimes(1);
      expect(appRepository.accessibleBy).toHaveBeenCalledWith(ability, "create");
      expect(appRepository.create).toHaveBeenCalledWith({
        userId: user.id,
        projectId,
        name: "Web shop",
        repository: "acme/web-shop",
        githubInstallationId: installation.id,
        productionBranch: "trunk",
        rootDirectory: null,
        preset: "vite",
        port: 3000,
        cpu: 0.5,
        memory: "512Mi",
        storage: "1Gi",
        env: { API_URL: "https://api.example.com" }
      });
      expect(appBuildService.queue).toHaveBeenCalledWith(app, { trigger: "import", branch: "trunk", commit });
      expect(deploymentProjectService.holdFilingProject).toHaveBeenCalledWith(projectId);
      expect(deploymentProjectService.holdFilingProject.mock.invocationCallOrder[0]).toBeLessThan(appRepository.create.mock.invocationCallOrder[0]);
    });

    it("holds no project outside an organization, where the app is filed into none", async () => {
      const { service, githubService, appRepository, deploymentProjectService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ isPrivate: false }));
      githubService.findCommit.mockResolvedValue(createGithubCommit());
      deploymentProjectService.resolveFilingProject.mockResolvedValue(undefined);
      appRepository.create.mockResolvedValue(createApp({ githubInstallationId: null }));

      await service.create(createInput({ repository: "acme/web-shop" }));

      expect(deploymentProjectService.holdFilingProject).not.toHaveBeenCalled();
    });

    it("creates the app on the branch asked for", async () => {
      const commit = createGithubCommit();
      const { service, githubService, appRepository, appBuildService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/web-shop", defaultBranch: "main" }));
      githubService.findCommit.mockResolvedValue(commit);
      const app = createApp({ githubInstallationId: null });
      appRepository.create.mockResolvedValue(app);

      await service.create(createInput({ repository: "acme/web-shop", branch: "release" }));

      expect(githubService.findCommit).toHaveBeenCalledWith({ owner: "acme", name: "web-shop" }, "release", undefined);
      expect(githubService.listFiles).toHaveBeenCalledWith({ owner: "acme", name: "web-shop" }, null, commit.sha, undefined);
      expect(appRepository.create).toHaveBeenCalledWith(expect.objectContaining({ productionBranch: "release" }));
      expect(appBuildService.queue).toHaveBeenCalledWith(app, { trigger: "import", branch: "release", commit });
    });

    it("creates the app in the root directory asked for, detecting the framework there", async () => {
      const commit = createGithubCommit();
      const { service, githubService, appRepository } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/monorepo", defaultBranch: "main" }));
      githubService.findCommit.mockResolvedValue(commit);
      githubService.listFiles.mockResolvedValue(["requirements.txt"]);
      githubService.readFile.mockResolvedValue("django==5.0\n");
      appRepository.create.mockResolvedValue(createApp({ githubInstallationId: null, rootDirectory: "services/api" }));

      await service.create(createInput({ repository: "acme/monorepo", rootDirectory: "services/api" }));

      const reference = { owner: "acme", name: "monorepo" };
      expect(githubService.listFiles).toHaveBeenCalledWith(reference, "services/api", commit.sha, undefined);
      expect(githubService.readFile).toHaveBeenCalledWith(reference, "services/api/requirements.txt", commit.sha, undefined);
      expect(appRepository.create).toHaveBeenCalledWith(expect.objectContaining({ rootDirectory: "services/api", preset: "django" }));
    });

    it("files nothing for a root directory the branch does not have", async () => {
      const { service, githubService, appRepository, appBuildService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/monorepo" }));
      githubService.findCommit.mockResolvedValue(createGithubCommit());
      githubService.listFiles.mockResolvedValue(undefined);

      await expect(service.create(createInput({ repository: "acme/monorepo", branch: "release", rootDirectory: "apps/web" }))).rejects.toMatchObject({
        status: 400,
        message: "Directory apps/web was not found on branch release",
        errorCode: "app_root_directory_not_found"
      });
      expect(appRepository.create).not.toHaveBeenCalled();
      expect(appBuildService.queue).not.toHaveBeenCalled();
    });

    it("creates an app of a public repository without an installation, even when its build is expected to fail", async () => {
      const { service, githubService, appRepository, appBuildService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository({ isPrivate: false }));
      githubService.findCommit.mockResolvedValue(createGithubCommit());
      const app = createApp({ githubInstallationId: null });
      appRepository.create.mockResolvedValue(app);
      const latestBuild = createAppBuild({ appId: app.id });
      appBuildService.queue.mockResolvedValue(latestBuild);

      const view = await service.create(createInput({ repository: "acme/web-shop" }));

      expect(view).toEqual({ app, latestBuild, repositoryAccess: "public", readiness: [expect.objectContaining({ code: "no_buildpack", severity: "error" })] });
      expect(appRepository.create).toHaveBeenCalledWith(expect.objectContaining({ githubInstallationId: null }));
    });

    it("rejects a branch the repository does not have", async () => {
      const { service, githubService, appRepository, appBuildService } = setup();
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.findCommit.mockResolvedValue(undefined);

      await expect(service.create(createInput({ repository: "acme/web-shop", branch: "release" }))).rejects.toMatchObject({
        status: 400,
        message: "Branch release was not found in this repository",
        errorCode: "app_branch_not_found"
      });
      expect(appRepository.create).not.toHaveBeenCalled();
      expect(appBuildService.queue).not.toHaveBeenCalled();
    });
  });

  describe("list", () => {
    it("lists the readable apps with their latest build and whether their repository is still reachable", async () => {
      const connected = createGithubInstallation();
      const publicApp = createApp({ githubInstallationId: null });
      const connectedApp = createApp({ githubInstallationId: connected.id });
      const disconnectedApp = createApp({ githubInstallationId: faker.string.uuid() });
      const publicBuild = createAppBuild({ appId: publicApp.id });
      const disconnectedBuild = createAppBuild({ appId: disconnectedApp.id });
      const { service, appRepository, appBuildRepository, ability } = setup({ connectedInstallations: [connected] });
      appRepository.findNewestFirst.mockResolvedValue([publicApp, connectedApp, disconnectedApp]);
      appBuildRepository.findNewestFirstByAppId.mockImplementation(async appId => [publicBuild, disconnectedBuild].filter(build => build.appId === appId));

      const views = await service.list();

      expect(views).toEqual([
        { app: publicApp, latestBuild: publicBuild, repositoryAccess: "public" },
        { app: connectedApp, latestBuild: null, repositoryAccess: "installation" },
        { app: disconnectedApp, latestBuild: disconnectedBuild, repositoryAccess: "disconnected" }
      ]);
      expect(appRepository.accessibleBy).toHaveBeenCalledWith(ability, "read");
      expect(appBuildRepository.findNewestFirstByAppId).toHaveBeenCalledWith(publicApp.id, 1);
    });
  });

  describe("get", () => {
    it("returns the readable app with its latest build", async () => {
      const app = createApp({ githubInstallationId: null });
      const latestBuild = createAppBuild({ appId: app.id });
      const { service, appRepository, appBuildRepository, ability } = setup({ app });
      appBuildRepository.findNewestFirstByAppId.mockResolvedValue([latestBuild]);

      const view = await service.get(app.id);

      expect(view).toEqual({ app, latestBuild, repositoryAccess: "public" });
      expect(appRepository.accessibleBy).toHaveBeenCalledWith(ability, "read");
      expect(appRepository.findById).toHaveBeenCalledWith(app.id);
      expect(appBuildRepository.findNewestFirstByAppId).toHaveBeenCalledWith(app.id, 1);
    });

    it("answers an app the caller cannot read as not found", async () => {
      const { service } = setup({ app: undefined });

      await expect(service.get(faker.string.uuid())).rejects.toMatchObject({ status: 404, message: "App not found" });
    });
  });

  describe("remove", () => {
    it("cancels unfinished builds and closes what the app runs before deleting it", async () => {
      const app = createApp();
      const { service, appRepository, appBuildService, runtime, ability } = setup({ app });

      await service.remove(app.id);

      expect(appRepository.accessibleBy.mock.calls).toEqual([[ability, "delete"]]);
      expect(appRepository.lockById).toHaveBeenCalledWith(app.id);
      expect(appBuildService.cancelUnfinished).toHaveBeenCalledWith(app);
      expect(appRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(appBuildService.cancelUnfinished.mock.invocationCallOrder[0]);
      expect(runtime.remove).toHaveBeenCalledWith(app);
      expect(appRepository.deleteById).toHaveBeenCalledWith(app.id);
      expect(appBuildService.cancelUnfinished.mock.invocationCallOrder[0]).toBeLessThan(runtime.remove.mock.invocationCallOrder[0]);
      expect(runtime.remove.mock.invocationCallOrder[0]).toBeLessThan(appRepository.deleteById.mock.invocationCallOrder[0]);
    });

    it("queues a prune of the app's images once it is deleted", async () => {
      const app = createApp();
      const { service, appRepository, appBuildService } = setup({ app });

      await service.remove(app.id);

      expect(appBuildService.queueImagePrune.mock.calls).toEqual([[app.id]]);
      expect(appRepository.deleteById.mock.invocationCallOrder[0]).toBeLessThan(appBuildService.queueImagePrune.mock.invocationCallOrder[0]);
    });

    it("closes what the app runs as read under the lock, outside the transaction", async () => {
      const app = createApp({ productionDeploymentRef: null });
      const locked = { ...app, productionDeploymentRef: "1234567" };
      const { service, appRepository, runtime, txService } = setup({ app });
      appRepository.lockById.mockResolvedValue(locked);

      await service.remove(app.id);

      expect(runtime.remove).toHaveBeenCalledWith(locked);
      expect(txService.outsideTransaction.mock.invocationCallOrder[0]).toBeLessThan(runtime.remove.mock.invocationCallOrder[0]);
    });

    it("keeps the app when what it runs cannot be closed", async () => {
      const app = createApp();
      const { service, appRepository, appBuildService, runtime } = setup({ app });
      runtime.remove.mockRejectedValue(new Error("chain unavailable"));

      await expect(service.remove(app.id)).rejects.toThrow("chain unavailable");
      expect(appRepository.deleteById).not.toHaveBeenCalled();
      expect(appBuildService.queueImagePrune).not.toHaveBeenCalled();
    });

    it("answers an app the caller cannot delete as not found and touches nothing", async () => {
      const { service, appBuildService, runtime, appRepository } = setup({ app: undefined });

      await expect(service.remove(faker.string.uuid())).rejects.toMatchObject({ status: 404, message: "App not found" });
      expect(appBuildService.cancelUnfinished).not.toHaveBeenCalled();
      expect(runtime.remove).not.toHaveBeenCalled();
      expect(appRepository.deleteById).not.toHaveBeenCalled();
    });
  });

  describe("listBuilds", () => {
    it("lists the newest builds of a readable app", async () => {
      const app = createApp();
      const builds = [createAppBuild({ appId: app.id }), createAppBuild({ appId: app.id })];
      const { service, appRepository, appBuildRepository, ability } = setup({ app });
      appBuildRepository.findNewestFirstByAppId.mockResolvedValue(builds);

      const listed = await service.listBuilds(app.id);

      expect(listed).toEqual(builds);
      expect(appRepository.accessibleBy).toHaveBeenCalledWith(ability, "read");
      expect(appBuildRepository.findNewestFirstByAppId).toHaveBeenCalledWith(app.id, 50);
    });

    it("answers an app the caller cannot read as not found", async () => {
      const { service, appBuildRepository } = setup({ app: undefined });

      await expect(service.listBuilds(faker.string.uuid())).rejects.toMatchObject({ status: 404, message: "App not found" });
      expect(appBuildRepository.findNewestFirstByAppId).not.toHaveBeenCalled();
    });
  });

  describe("getBuild", () => {
    it("returns a build of a readable app with the app", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id });
      const { service, appRepository, appBuildRepository, ability } = setup({ app, builds: [build] });

      const found = await service.getBuild(app.id, build.id);

      expect(found).toEqual({ app, build });
      expect(appRepository.accessibleBy).toHaveBeenCalledWith(ability, "read");
      expect(appBuildRepository.findById).toHaveBeenCalledWith(build.id);
    });

    it("answers a build of another app as not found", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: faker.string.uuid() });
      const { service } = setup({ app, builds: [build] });

      await expect(service.getBuild(app.id, build.id)).rejects.toMatchObject({ status: 404, message: "Deployment not found" });
    });

    it("answers a build that does not exist as not found", async () => {
      const app = createApp();
      const { service } = setup({ app, builds: [] });

      await expect(service.getBuild(app.id, faker.string.uuid())).rejects.toMatchObject({ status: 404, message: "Deployment not found" });
    });
  });

  describe("redeploy", () => {
    it("queues a build of the newest commit of the production branch", async () => {
      const installation = createGithubInstallation();
      const app = createApp({ repository: "acme/web-shop", productionBranch: "release", githubInstallationId: installation.id });
      const commit = createGithubCommit();
      const build = createAppBuild({ appId: app.id, trigger: "manual" });
      const { service, appRepository, githubService, appBuildService, ability } = setup({ app, connectedInstallations: [installation] });
      githubService.createInstallationToken.mockResolvedValue("ghs_installation_token");
      githubService.findRepository.mockResolvedValue(createGithubRepository({ fullName: "acme/web-shop", isPrivate: true }));
      githubService.findCommit.mockResolvedValue(commit);
      appBuildService.queue.mockResolvedValue(build);

      const redeployed = await service.redeploy(app.id);

      expect(redeployed).toEqual({ app, build });
      expect(appRepository.accessibleBy).toHaveBeenCalledWith(ability, "update");
      expect(githubService.findCommit).toHaveBeenCalledWith({ owner: "acme", name: "web-shop" }, "release", "ghs_installation_token");
      expect(appBuildService.queue).toHaveBeenCalledWith(app, { trigger: "manual", branch: "release", commit });
    });

    it("checks that the owner can fund the build before queueing it", async () => {
      const app = createApp({ githubInstallationId: null });
      const { service, githubService, appBuildService, runtime } = setup({ app });
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.findCommit.mockResolvedValue(createGithubCommit());

      await service.redeploy(app.id);

      expect(runtime.assertCanStartBuild).toHaveBeenCalledWith(app);
      expect(runtime.assertCanStartBuild.mock.invocationCallOrder[0]).toBeLessThan(appBuildService.queue.mock.invocationCallOrder[0]);
    });

    it("queues no build when the owner cannot fund it", async () => {
      const app = createApp({ githubInstallationId: null });
      const { service, githubService, appBuildService, runtime } = setup({ app });
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.findCommit.mockResolvedValue(createGithubCommit());
      const refusal = createError(402, "Not enough balance to cover the deployment deposit.", { errorCode: "insufficient_balance" });
      runtime.assertCanStartBuild.mockRejectedValue(refusal);

      await expect(service.redeploy(app.id)).rejects.toBe(refusal);

      expect(appBuildService.queue).not.toHaveBeenCalled();
    });

    it("rejects a redeploy when the production branch is gone", async () => {
      const app = createApp({ githubInstallationId: null, productionBranch: "release" });
      const { service, githubService, appBuildService } = setup({ app });
      githubService.findRepository.mockResolvedValue(createGithubRepository());
      githubService.findCommit.mockResolvedValue(undefined);

      await expect(service.redeploy(app.id)).rejects.toMatchObject({ status: 400, message: "Branch release was not found in this repository" });
      expect(appBuildService.queue).not.toHaveBeenCalled();
    });

    it("answers an app the caller cannot update as not found", async () => {
      const { service, githubService } = setup({ app: undefined });

      await expect(service.redeploy(faker.string.uuid())).rejects.toMatchObject({ status: 404, message: "App not found" });
      expect(githubService.findCommit).not.toHaveBeenCalled();
    });
  });

  describe("rollback", () => {
    it("queues a rollback to a build that became ready", async () => {
      const app = createApp({ productionBuildId: faker.string.uuid() });
      const target = createAppBuild({ appId: app.id, status: "ready", image: `registry.example.com/apps/${app.id}@sha256:abc` });
      const rollback = createAppBuild({ appId: app.id, trigger: "rollback", status: "deploying" });
      const { service, appRepository, appBuildService, ability } = setup({ app, builds: [target] });
      appBuildService.queueRollback.mockResolvedValue(rollback);

      const rolledBack = await service.rollback(app.id, target.id);

      expect(rolledBack).toEqual({ app, build: rollback });
      expect(appRepository.accessibleBy).toHaveBeenCalledWith(ability, "update");
      expect(appBuildService.queueRollback).toHaveBeenCalledWith(app, target);
    });

    it("checks that the owner can fund the release of the target's image before queueing it", async () => {
      const app = createApp();
      const target = createAppBuild({ appId: app.id, status: "ready", image: `registry.example.com/apps/${app.id}@sha256:abc` });
      const { service, appBuildService, runtime } = setup({ app, builds: [target] });

      await service.rollback(app.id, target.id);

      expect(runtime.assertCanDeploy).toHaveBeenCalledWith(app, { image: target.image });
      expect(runtime.assertCanDeploy.mock.invocationCallOrder[0]).toBeLessThan(appBuildService.queueRollback.mock.invocationCallOrder[0]);
    });

    it("queues no rollback when the owner cannot fund it", async () => {
      const app = createApp();
      const target = createAppBuild({ appId: app.id, status: "ready", image: `registry.example.com/apps/${app.id}@sha256:abc` });
      const { service, appBuildService, runtime } = setup({ app, builds: [target] });
      const refusal = createError(402, "Not enough balance to cover the deployment deposit.", { errorCode: "insufficient_balance" });
      runtime.assertCanDeploy.mockRejectedValue(refusal);

      await expect(service.rollback(app.id, target.id)).rejects.toBe(refusal);

      expect(appBuildService.queueRollback).not.toHaveBeenCalled();
    });

    it("rejects a rollback to a build that never became ready", async () => {
      const app = createApp();
      const target = createAppBuild({ appId: app.id, status: "failed", image: `registry.example.com/apps/${app.id}@sha256:abc` });
      const { service, appBuildService } = setup({ app, builds: [target] });

      await expect(service.rollback(app.id, target.id)).rejects.toMatchObject({
        status: 409,
        message: "Only a deployment that became ready can be rolled back to",
        errorCode: "app_build_not_deployable"
      });
      expect(appBuildService.queueRollback).not.toHaveBeenCalled();
    });

    it("rejects a rollback to a build without an image", async () => {
      const app = createApp();
      const target = createAppBuild({ appId: app.id, status: "ready", image: null });
      const { service, appBuildService } = setup({ app, builds: [target] });

      await expect(service.rollback(app.id, target.id)).rejects.toMatchObject({ status: 409, errorCode: "app_build_not_deployable" });
      expect(appBuildService.queueRollback).not.toHaveBeenCalled();
    });

    it("rejects a rollback to the build production already runs", async () => {
      const target = createAppBuild({ status: "ready", image: "registry.example.com/apps/x@sha256:abc" });
      const app = createApp({ id: target.appId, productionBuildId: target.id });
      const { service, appBuildService } = setup({ app, builds: [target] });

      await expect(service.rollback(app.id, target.id)).rejects.toMatchObject({
        status: 409,
        message: "Production already runs this deployment",
        errorCode: "app_build_already_live"
      });
      expect(appBuildService.queueRollback).not.toHaveBeenCalled();
    });

    it("answers a build of another app as not found", async () => {
      const app = createApp();
      const target = createAppBuild({ status: "ready", image: "registry.example.com/apps/x@sha256:abc" });
      const { service, appBuildService } = setup({ app, builds: [target] });

      await expect(service.rollback(app.id, target.id)).rejects.toMatchObject({ status: 404, message: "Deployment not found" });
      expect(appBuildService.queueRollback).not.toHaveBeenCalled();
    });
  });

  function setupGithubServiceWithSharedToken(payloadsByPath: Record<string, unknown>) {
    const config = envSchema.parse({ GITHUB_API_URL: GITHUB_API_URL, GITHUB_PAT: "console-pat" });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      const payload = payloadsByPath[new URL(String(url)).pathname];

      return payload === undefined ? Response.json({ message: "Not Found" }, { status: 404 }) : Response.json(payload);
    });
    onTestFinished(() => fetchMock.mockRestore());
    const createLogger = vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>());
    const githubService = new GithubService(config, createLogger, mock<GithubSharedTokenBudget>());
    const pageRequests = () =>
      fetchMock.mock.calls.filter(([, init]) => (init?.headers as Record<string, string>).Authorization === "Bearer console-pat").length;

    return { githubService, pageRequests };
  }

  function setup(
    input: {
      app?: AppOutput;
      builds?: AppBuildOutput[];
      connectedInstallations?: GithubInstallationOutput[];
      organization?: "deleted" | "unknown";
      githubService?: GithubService;
    } = {}
  ) {
    const user = createUser();
    const ability = createMongoAbility([{ action: "manage", subject: "all" }]);
    const authService = mock<AuthService>();
    authService.currentUser = user;
    authService.ability = ability;
    const appRepository = mock<AppRepository>();
    appRepository.accessibleBy.mockReturnValue(appRepository);
    appRepository.findById.mockResolvedValue(input.app);
    appRepository.lockById.mockResolvedValue(input.app);
    const appBuildRepository = mock<AppBuildRepository>();
    appBuildRepository.findById.mockImplementation(async id => input.builds?.find(build => build.id === id));
    appBuildRepository.findNewestFirstByAppId.mockResolvedValue([]);
    const connectedInstallations = input.connectedInstallations ?? [];
    const githubInstallationRepository = mock<GithubInstallationRepository>();
    githubInstallationRepository.findConnected.mockResolvedValue(connectedInstallations);
    githubInstallationRepository.findConnectedById.mockImplementation(async id => connectedInstallations.find(installation => installation.id === id));
    const githubService = mock<GithubService>();
    githubService.listBranches.mockResolvedValue([]);
    githubService.listFiles.mockResolvedValue([]);
    const appBuildService = mock<AppBuildService>();
    const deploymentProjectService = mock<DeploymentProjectService>();
    const txService = mock<TxService>({ transaction: vi.fn(callback => callback()), outsideTransaction: vi.fn(callback => callback()) });
    const organization = createOrganization({ type: "team" });
    const organizationRepository = mock<OrganizationRepository>();
    organizationRepository.findOneByAndLock.mockResolvedValue(input.organization === "deleted" ? undefined : organization);
    const executionContextService = mock<ExecutionContextService>();
    executionContextService.get
      .calledWith("ORGANIZATION_CONTEXT")
      .mockReturnValue(input.organization === "unknown" ? undefined : createOrganizationContext({ organizationId: organization.id }));
    const runtime = mock<AppRuntime>();

    const service = new AppService(
      appRepository,
      appBuildRepository,
      githubInstallationRepository,
      input.githubService ?? githubService,
      appBuildService,
      deploymentProjectService,
      authService,
      txService,
      organizationRepository,
      executionContextService,
      runtime
    );

    return {
      service,
      user,
      ability,
      organization,
      organizationRepository,
      appRepository,
      appBuildRepository,
      githubInstallationRepository,
      githubService,
      appBuildService,
      deploymentProjectService,
      txService,
      runtime
    };
  }
});

function createInput(overrides: Partial<CreateAppRequest["data"]> & Pick<CreateAppRequest["data"], "repository">): CreateAppRequest["data"] {
  return {
    name: faker.word.noun(),
    port: 8080,
    cpu: 0.5,
    memory: "512Mi",
    storage: "1Gi",
    env: {},
    ...overrides
  };
}
