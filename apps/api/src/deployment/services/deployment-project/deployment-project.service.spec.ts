import { mock } from "@akashnetwork/dev-config/test/mock";
import { createMongoAbility, type MongoAbility } from "@casl/ability";
import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";

import { organizationRules } from "@src/auth/services/ability/ability-rules";
import type { AuthService } from "@src/auth/services/auth.service";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import type { TxService } from "@src/core/services/tx/tx.service";
import type {
  DeploymentLocation,
  DeploymentSettingRepository,
  DeploymentSettingsOutput
} from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { MOVE_DEPLOYMENT_ALERTS_RETRY_OPTIONS, MoveDeploymentAlertsJob } from "@src/deployment/services/move-deployment-alerts/move-deployment-alerts.job";
import type { AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import type { OrganizationRole } from "@src/organization/model-schemas/organization-member/organization-member.schema";
import type { ProjectOutput, ProjectRepository } from "@src/organization/repositories/project/project.repository";
import type { OrganizationActivityService } from "@src/organization/services/organization-activity/organization-activity.service";
import type { ProjectScope } from "@src/organization/types/organization-context";
import { APP_IMPORT_FORBIDDEN_ERROR_CODE, DeploymentProjectService, PROJECT_REQUIRED_ERROR_CODE } from "./deployment-project.service";

import { createApp } from "@test/seeders/git-deployment.seeder";
import { createOrganizationContext, createProjectsScope } from "@test/seeders/organization-context.seeder";
import { createUser } from "@test/seeders/user.seeder";

const APP_IMPORT_FORBIDDEN = {
  status: 403,
  message: "Importing a repository needs write access to a project in this organization",
  errorCode: APP_IMPORT_FORBIDDEN_ERROR_CODE
};

describe(DeploymentProjectService.name, () => {
  describe("resolveFilingProject", () => {
    it("ignores the requested project for a request running in no organization", async () => {
      const { service, projectRepository } = setup({ withoutContext: true });

      await expect(service.resolveFilingProject(faker.string.uuid())).resolves.toBeUndefined();

      expect(projectRepository.findOneBy).not.toHaveBeenCalled();
    });

    it("files into the live project the request names", async () => {
      const { service, projectRepository, project } = setup();

      await expect(service.resolveFilingProject(project.id)).resolves.toBe(project.id);

      expect(projectRepository.findOneBy).toHaveBeenCalledWith({ id: project.id, deletedAt: null });
    });

    it("refuses with 404 a requested project it cannot find", async () => {
      const { service, projectRepository } = setup();
      projectRepository.findOneBy.mockResolvedValue(undefined);

      await expect(service.resolveFilingProject(faker.string.uuid())).rejects.toMatchObject({ status: 404, message: "Project not found" });
    });

    it("refuses with 404 a requested project outside the caller's scope", async () => {
      const { service, project } = setup({ scopedProjectIds: [faker.string.uuid()] });

      await expect(service.resolveFilingProject(project.id)).rejects.toMatchObject({ status: 404 });
    });

    it("files into the default project when the request names none", async () => {
      const { service, projectRepository, project } = setup();

      await expect(service.resolveFilingProject()).resolves.toBe(project.id);

      expect(projectRepository.findOneBy).toHaveBeenCalledWith({ isDefault: true, deletedAt: null });
    });

    it("files into the one project the caller is held to when the request names none", async () => {
      const soleProjectId = faker.string.uuid();
      const { service, projectRepository, project } = setup({
        projectScope: createProjectsScope([soleProjectId]),
        scopedProjectIds: [soleProjectId]
      });
      projectRepository.findOneBy.mockResolvedValue({ ...project, id: soleProjectId });

      await expect(service.resolveFilingProject()).resolves.toBe(soleProjectId);

      expect(projectRepository.findOneBy).toHaveBeenCalledWith({ id: soleProjectId, deletedAt: null });
    });

    it("files into the one project the caller may write to among the projects it reads", async () => {
      const [readOnlyProjectId, writableProjectId] = [faker.string.uuid(), faker.string.uuid()];
      const { service, projectRepository, project } = setup({
        projectScope: createProjectsScope([readOnlyProjectId, writableProjectId], { writableProjectIds: [writableProjectId] }),
        scopedProjectIds: [writableProjectId]
      });
      projectRepository.findOneBy.mockResolvedValue({ ...project, id: writableProjectId });

      await expect(service.resolveFilingProject()).resolves.toBe(writableProjectId);

      expect(projectRepository.findOneBy).toHaveBeenCalledWith({ id: writableProjectId, deletedAt: null });
    });

    it("files into the default project for a caller reaching several projects", async () => {
      const { service, projectRepository, project } = setup({ projectScope: createProjectsScope([faker.string.uuid(), faker.string.uuid()]) });

      await expect(service.resolveFilingProject()).resolves.toBe(project.id);

      expect(projectRepository.findOneBy).toHaveBeenCalledWith({ isDefault: true, deletedAt: null });
    });

    it("asks for a project when the one project the caller is held to is gone", async () => {
      const { service, projectRepository } = setup({ projectScope: createProjectsScope([faker.string.uuid()]) });
      projectRepository.findOneBy.mockResolvedValue(undefined);

      await expect(service.resolveFilingProject()).rejects.toMatchObject({ status: 400, errorCode: PROJECT_REQUIRED_ERROR_CODE });
    });

    it("asks for a project when the default project is outside the caller's scope", async () => {
      const { service } = setup({ scopedProjectIds: [faker.string.uuid()] });

      await expect(service.resolveFilingProject()).rejects.toMatchObject({
        status: 400,
        message: "Choose a project to deploy into",
        errorCode: PROJECT_REQUIRED_ERROR_CODE
      });
    });

    it("asks for a project when the organization has no live default project", async () => {
      const { service, projectRepository } = setup();
      projectRepository.findOneBy.mockResolvedValue(undefined);

      await expect(service.resolveFilingProject()).rejects.toMatchObject({ status: 400, errorCode: PROJECT_REQUIRED_ERROR_CODE });
    });

    it("files an App into a project the caller may import into", async () => {
      const { service, project } = setup();

      await expect(service.resolveFilingProject(project.id, "App")).resolves.toBe(project.id);
    });

    it("refuses with 404 an App filed into a project outside the caller's scope", async () => {
      const { service, project } = setup({ scopedProjectIds: [faker.string.uuid()] });

      await expect(service.resolveFilingProject(project.id, "App")).rejects.toMatchObject({ status: 404, message: "Project not found" });
    });

    it("asks for a project to import the repository into when the default project is outside the caller's scope", async () => {
      const { service } = setup({ scopedProjectIds: [faker.string.uuid()] });

      await expect(service.resolveFilingProject(undefined, "App")).rejects.toMatchObject({
        status: 400,
        message: "Choose a project to import the repository into",
        errorCode: PROJECT_REQUIRED_ERROR_CODE
      });
    });

    it("files a template into a project the caller may save templates in", async () => {
      const { service, project } = setup({ templateProjectIds: [faker.string.uuid()] });

      await expect(service.resolveFilingProject(project.id)).resolves.toBe(project.id);
      await expect(service.resolveFilingProject(project.id, "Template")).rejects.toMatchObject({ status: 404 });
    });

    it("asks for a project to save the template in when the default project is outside the caller's template rules", async () => {
      const { service, project } = setup({ templateProjectIds: [faker.string.uuid()] });

      await expect(service.resolveFilingProject()).resolves.toBe(project.id);
      await expect(service.resolveFilingProject(undefined, "Template")).rejects.toMatchObject({
        status: 400,
        message: "Choose a project to save the template in",
        errorCode: PROJECT_REQUIRED_ERROR_CODE
      });
    });
  });

  describe("assertCanImportApp", () => {
    it.each(["owner", "admin"] as const)("lets an organization-wide %s import into any live project", async role => {
      const { service, projectRepository, context } = setup({ role, withOrganizationRules: true, activeProjectIds: [faker.string.uuid()] });

      await expect(service.assertCanImportApp()).resolves.toBeUndefined();

      expect(projectRepository.findActiveIdsOf).toHaveBeenCalledWith(context.organizationId);
    });

    it("refuses an organization-wide owner of an organization without a live project", async () => {
      const { service } = setup({ role: "owner", withOrganizationRules: true, activeProjectIds: [] });

      await expect(service.assertCanImportApp()).rejects.toMatchObject(APP_IMPORT_FORBIDDEN);
    });

    it("lets a member import into the one project they may write to, without looking up the organization's projects", async () => {
      const [readOnlyProjectId, writableProjectId] = [faker.string.uuid(), faker.string.uuid()];
      const { service, projectRepository } = setup({
        role: "member",
        withOrganizationRules: true,
        projectScope: createProjectsScope([readOnlyProjectId, writableProjectId], { writableProjectIds: [writableProjectId] })
      });

      await expect(service.assertCanImportApp()).resolves.toBeUndefined();

      expect(projectRepository.findActiveIdsOf).not.toHaveBeenCalled();
    });

    it("lets a member reaching every project of the organization import", async () => {
      const projectIds = [faker.string.uuid(), faker.string.uuid()];
      const { service } = setup({ role: "member", withOrganizationRules: true, projectScope: createProjectsScope(projectIds) });

      await expect(service.assertCanImportApp()).resolves.toBeUndefined();
    });

    it("lets a project-bound key import into the project it is bound to", async () => {
      const projectId = faker.string.uuid();
      const { service } = setup({ role: "member", withOrganizationRules: true, projectScope: createProjectsScope([projectId]), apiKeyProjectId: projectId });

      await expect(service.assertCanImportApp()).resolves.toBeUndefined();
    });

    it("refuses a member granted no project", async () => {
      const { service } = setup({ role: "member", withOrganizationRules: true, projectScope: createProjectsScope([]) });

      await expect(service.assertCanImportApp()).rejects.toMatchObject(APP_IMPORT_FORBIDDEN);
    });

    it("refuses a member who may only read the projects they reach", async () => {
      const { service } = setup({
        role: "member",
        withOrganizationRules: true,
        projectScope: createProjectsScope([faker.string.uuid()], { writableProjectIds: [] })
      });

      await expect(service.assertCanImportApp()).rejects.toMatchObject(APP_IMPORT_FORBIDDEN);
    });

    it("refuses a member whose writable project lies outside the projects they reach", async () => {
      const { service } = setup({
        role: "member",
        withOrganizationRules: true,
        projectScope: createProjectsScope([faker.string.uuid()], { writableProjectIds: [faker.string.uuid()] })
      });

      await expect(service.assertCanImportApp()).rejects.toMatchObject(APP_IMPORT_FORBIDDEN);
    });

    it("refuses a viewer of a project", async () => {
      const projectId = faker.string.uuid();
      const { service } = setup({
        role: "viewer",
        withOrganizationRules: true,
        projectScope: createProjectsScope([projectId], { writableProjectIds: [projectId] })
      });

      await expect(service.assertCanImportApp()).rejects.toMatchObject(APP_IMPORT_FORBIDDEN);
    });

    it("refuses a billing member", async () => {
      const { service } = setup({ role: "billing", withOrganizationRules: true, projectScope: createProjectsScope([]) });

      await expect(service.assertCanImportApp()).rejects.toMatchObject(APP_IMPORT_FORBIDDEN);
    });

    it("refuses a project-bound key narrowed to no project", async () => {
      const { service } = setup({
        role: "member",
        withOrganizationRules: true,
        projectScope: createProjectsScope([]),
        apiKeyProjectId: faker.string.uuid()
      });

      await expect(service.assertCanImportApp()).rejects.toMatchObject(APP_IMPORT_FORBIDDEN);
    });

    it("refuses a request running in no organization", async () => {
      const { service, projectRepository } = setup({ withoutContext: true });

      await expect(service.assertCanImportApp()).rejects.toMatchObject(APP_IMPORT_FORBIDDEN);

      expect(projectRepository.findActiveIdsOf).not.toHaveBeenCalled();
    });
  });

  describe("holdFilingProject", () => {
    it("holds the live project it is given", async () => {
      const { service, projectRepository, project } = setup();

      await expect(service.holdFilingProject(project.id)).resolves.toBeUndefined();

      expect(projectRepository.findActiveAndLock).toHaveBeenCalledWith(project.id);
    });

    it("refuses with 404 a project deleted since it was resolved", async () => {
      const { service, projectRepository } = setup();
      projectRepository.findActiveAndLock.mockResolvedValue(undefined);

      await expect(service.holdFilingProject(faker.string.uuid())).rejects.toMatchObject({ status: 404, message: "Project not found" });
    });
  });

  describe("move", () => {
    it("files the deployment into the target project and records the move in that project", async () => {
      const { service, scopedSettingRepository, organizationActivityService, deployment, target, context, user } = setup();

      await expect(service.move(deployment.dseq, target.id)).resolves.toEqual({ dseq: deployment.dseq, projectId: target.id });

      expect(scopedSettingRepository.updateById).toHaveBeenCalledWith(deployment.id, { projectId: target.id });
      expect(organizationActivityService.record).toHaveBeenCalledWith({
        organizationId: context.organizationId,
        projectId: target.id,
        type: "deployment_moved",
        actorUserId: user.id,
        payload: { dseq: deployment.dseq, name: deployment.name, toProjectName: target.name }
      });
    });

    it("refuses to move a deployment an App runs, which stays in the App's project", async () => {
      const { service, appRepository, scopedSettingRepository, organizationActivityService, deployment, target } = setup();
      appRepository.findOneBy.mockResolvedValue(createApp({ productionDeploymentRef: deployment.dseq }));

      await expect(service.move(deployment.dseq, target.id)).rejects.toMatchObject({
        status: 409,
        message: "An App runs this deployment, so it stays in the App's project",
        errorCode: "deployment_run_by_app"
      });
      expect(appRepository.findOneBy).toHaveBeenCalledWith({ productionDeploymentRef: deployment.dseq });
      expect(scopedSettingRepository.updateById).not.toHaveBeenCalled();
      expect(organizationActivityService.record).not.toHaveBeenCalled();
    });

    it("re-files the deployment's past activities of the organization into the target project", async () => {
      const { service, organizationActivityService, deployment, target, context } = setup();

      await service.move(deployment.dseq, target.id);

      expect(organizationActivityService.refileDeploymentActivities).toHaveBeenCalledWith({
        organizationId: context.organizationId,
        dseq: deployment.dseq,
        projectId: target.id
      });
    });

    it("queues the move of the deployment's alerts of the organization into the target project", async () => {
      const { service, jobQueueService, deployment, target, context } = setup();

      await service.move(deployment.dseq, target.id);

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        new MoveDeploymentAlertsJob({ organizationId: context.organizationId, dseq: deployment.dseq }),
        MOVE_DEPLOYMENT_ALERTS_RETRY_OPTIONS
      );
    });

    it("reads and writes the deployment under the caller's update rules, inside one transaction", async () => {
      const { service, deploymentSettingRepository, scopedSettingRepository, projectRepository, txService, ability, deployment, target } = setup();

      await service.move(deployment.dseq, target.id);

      expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(ability, "update");
      expect(scopedSettingRepository.find).toHaveBeenCalledWith({ dseq: deployment.dseq });
      expect(projectRepository.findActiveAndLock).toHaveBeenCalledWith(target.id);
      expect(txService.transaction.mock.invocationCallOrder[0]).toBeLessThan(scopedSettingRepository.find.mock.invocationCallOrder[0]);
    });

    it("moves the caller's own deployment when another one of the organization shares its dseq", async () => {
      const { service, scopedSettingRepository, deployment, target, user } = setup();
      const own = mock<DeploymentSettingsOutput>({ id: faker.string.uuid(), userId: user.id, dseq: deployment.dseq, projectId: faker.string.uuid() });
      scopedSettingRepository.find.mockResolvedValue([deployment, own]);

      await service.move(deployment.dseq, target.id);

      expect(scopedSettingRepository.updateById).toHaveBeenCalledWith(own.id, { projectId: target.id });
    });

    it("changes nothing, records nothing and queues nothing for a deployment already in the target project", async () => {
      const { service, scopedSettingRepository, organizationActivityService, jobQueueService, deployment, target } = setup();
      scopedSettingRepository.find.mockResolvedValue([{ ...deployment, projectId: target.id }]);

      await expect(service.move(deployment.dseq, target.id)).resolves.toEqual({ dseq: deployment.dseq, projectId: target.id });

      expect(scopedSettingRepository.updateById).not.toHaveBeenCalled();
      expect(organizationActivityService.refileDeploymentActivities).not.toHaveBeenCalled();
      expect(organizationActivityService.record).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it.each<OrganizationRole>(["member", "viewer", "billing"])("refuses a %s with 403 before reading anything", async role => {
      const { service, txService, deployment, target } = setup({ role });

      await expect(service.move(deployment.dseq, target.id)).rejects.toMatchObject({
        status: 403,
        message: "Only owners and admins can move deployments between projects"
      });

      expect(txService.transaction).not.toHaveBeenCalled();
    });

    it("refuses with 403 outside an organization context", async () => {
      const { service, txService, deployment, target } = setup({ withoutContext: true });

      await expect(service.move(deployment.dseq, target.id)).rejects.toMatchObject({
        status: 403,
        message: "Deployments are filed into projects of an organization and this request runs in none"
      });

      expect(txService.transaction).not.toHaveBeenCalled();
    });

    it("refuses with 404 a deployment outside the caller's reach", async () => {
      const { service, scopedSettingRepository, target } = setup();
      scopedSettingRepository.find.mockResolvedValue([]);

      await expect(service.move(faker.string.numeric(8), target.id)).rejects.toMatchObject({ status: 404, message: "Deployment not found" });

      expect(scopedSettingRepository.updateById).not.toHaveBeenCalled();
    });

    it("refuses with 404 a target project that is deleted or belongs to another organization", async () => {
      const { service, scopedSettingRepository, projectRepository, organizationActivityService, jobQueueService, deployment } = setup();
      projectRepository.findActiveAndLock.mockResolvedValue(undefined);

      await expect(service.move(deployment.dseq, faker.string.uuid())).rejects.toMatchObject({ status: 404, message: "Project not found" });

      expect(scopedSettingRepository.updateById).not.toHaveBeenCalled();
      expect(organizationActivityService.record).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("refuses with 404 a target project outside the caller's scope", async () => {
      const { service, scopedSettingRepository, deployment, target } = setup({ role: "admin", scopedProjectIds: [faker.string.uuid()] });

      await expect(service.move(deployment.dseq, target.id)).rejects.toMatchObject({ status: 404, message: "Project not found" });

      expect(scopedSettingRepository.updateById).not.toHaveBeenCalled();
    });
  });

  describe("findLocation", () => {
    it("locates the deployment among the caller's organizations", async () => {
      const { service, deploymentSettingRepository, user } = setup();
      const location = { organizationId: faker.string.uuid(), organizationSlug: faker.lorem.slug(), projectId: faker.string.uuid() };
      deploymentSettingRepository.findLocation.mockResolvedValue(location);

      await expect(service.findLocation("1234", { acrossOrganizations: true })).resolves.toEqual(location);

      expect(deploymentSettingRepository.findLocation).toHaveBeenCalledWith({ userId: user.id, dseq: "1234", within: undefined });
    });

    it("holds a lookup that may not cross organizations to the active organization", async () => {
      const { service, deploymentSettingRepository, context } = setup();
      deploymentSettingRepository.findLocation.mockResolvedValue(mock<DeploymentLocation>());

      await service.findLocation("1234", { acrossOrganizations: false });

      expect(deploymentSettingRepository.findLocation).toHaveBeenCalledWith(
        expect.objectContaining({ within: { organizationId: context.organizationId, projectIds: undefined } })
      );
    });

    it("holds a lookup that may not cross organizations to the projects the request is narrowed to", async () => {
      const projectIds = [faker.string.uuid()];
      const { service, deploymentSettingRepository, context } = setup({ projectScope: createProjectsScope(projectIds) });
      deploymentSettingRepository.findLocation.mockResolvedValue(mock<DeploymentLocation>());

      await service.findLocation("1234", { acrossOrganizations: false });

      expect(deploymentSettingRepository.findLocation).toHaveBeenCalledWith(
        expect.objectContaining({ within: { organizationId: context.organizationId, projectIds } })
      );
    });

    it("refuses with 404 a deployment in none of the caller's organizations", async () => {
      const { service, deploymentSettingRepository } = setup();
      deploymentSettingRepository.findLocation.mockResolvedValue(undefined);

      await expect(service.findLocation("1234", { acrossOrganizations: true })).rejects.toMatchObject({ status: 404, message: "Deployment not found" });
    });
  });

  function setup(input?: {
    role?: OrganizationRole;
    scopedProjectIds?: string[];
    projectScope?: ProjectScope;
    templateProjectIds?: string[];
    withoutContext?: boolean;
    withOrganizationRules?: boolean;
    apiKeyProjectId?: string;
    activeProjectIds?: string[];
  }) {
    const user = createUser();
    const context = createOrganizationContext({ role: input?.role ?? "owner", projectScope: input?.projectScope });
    const projectConditions = input?.scopedProjectIds ? { projectId: { $in: input.scopedProjectIds } } : {};
    const ability = input?.withOrganizationRules
      ? createMongoAbility<MongoAbility>(organizationRules(user, context, input.apiKeyProjectId ? { projectId: input.apiKeyProjectId } : undefined))
      : createMongoAbility<MongoAbility>([
          { action: "create", subject: "DeploymentSetting", conditions: { organizationId: context.organizationId, userId: user.id, ...projectConditions } },
          {
            action: "create",
            subject: "Template",
            conditions: { organizationId: context.organizationId, projectId: { $in: input?.templateProjectIds ?? [] } }
          },
          { action: "create", subject: "App", conditions: { organizationId: context.organizationId, ...projectConditions } }
        ]);
    const project = mock<ProjectOutput>({ id: faker.string.uuid(), organizationId: context.organizationId, name: faker.word.noun() });
    const target = mock<ProjectOutput>({ id: faker.string.uuid(), organizationId: context.organizationId, name: faker.word.noun() });
    const deployment = mock<DeploymentSettingsOutput>({
      id: faker.string.uuid(),
      userId: faker.string.uuid(),
      dseq: faker.string.numeric(8),
      projectId: project.id,
      name: faker.word.noun()
    });

    const projectRepository = mock<ProjectRepository>();
    projectRepository.findOneBy.mockResolvedValue(project);
    projectRepository.findActiveAndLock.mockResolvedValue(target);
    projectRepository.findActiveIdsOf.mockResolvedValue(input?.activeProjectIds ?? []);
    const scopedSettingRepository = mock<DeploymentSettingRepository>();
    scopedSettingRepository.find.mockResolvedValue([deployment]);
    const deploymentSettingRepository = mock<DeploymentSettingRepository>();
    deploymentSettingRepository.accessibleBy.mockReturnValue(scopedSettingRepository);
    const appRepository = mock<AppRepository>();
    appRepository.findOneBy.mockResolvedValue(undefined);
    const organizationActivityService = mock<OrganizationActivityService>();
    const authService = mock<AuthService>({ currentUser: user });
    authService.ability = ability;
    const executionContextService = mock<ExecutionContextService>();
    executionContextService.hasContext.mockReturnValue(!input?.withoutContext);
    executionContextService.get.calledWith("ORGANIZATION_CONTEXT").mockReturnValue(context);
    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async callback => await callback());
    const jobQueueService = mock<JobQueueService>();

    const service = new DeploymentProjectService(
      projectRepository,
      deploymentSettingRepository,
      appRepository,
      organizationActivityService,
      authService,
      executionContextService,
      txService,
      jobQueueService
    );

    return {
      service,
      projectRepository,
      deploymentSettingRepository,
      scopedSettingRepository,
      appRepository,
      organizationActivityService,
      txService,
      jobQueueService,
      ability,
      context,
      user,
      project,
      target,
      deployment
    };
  }
});
