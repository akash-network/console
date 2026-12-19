import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { subMinutes } from "date-fns";
import { container } from "tsyringe";

import { AbilityService } from "@src/auth/services/ability/ability.service";
import { ORGANIZATION_FORBIDDEN_ERROR_CODE } from "@src/core/repositories/org-scoped.repository";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TxService } from "@src/core/services/tx/tx.service";
import type { OrganizationContext } from "@src/organization/types/organization-context";
import type { UserOutput } from "@src/user/repositories";
import { type AppInput, AppRepository, isAppBusy } from "./app.repository";

import { createRepositoryName, seedApp, seedGithubInstallation } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner, seedProject } from "@test/seeders/db/organization.seeder";
import { createOrganizationContext, createProjectsScope } from "@test/seeders/organization-context.seeder";

describe(AppRepository.name, () => {
  describe("create", () => {
    it("files an app written without a project into its organization's default project", async () => {
      const { repository, tenant, runIn } = await setup();

      const app = await runIn(tenant, ability => repository.accessibleBy(ability, "create").create(appInputOf(tenant)));

      expect(app).toMatchObject({ organizationId: tenant.organization.id, projectId: tenant.project.id, userId: tenant.owner.id });
    });

    it("refuses an app filed into another organization", async () => {
      const { repository, tenant, other, runIn } = await setup();

      await expect(
        runIn(tenant, ability => repository.accessibleBy(ability, "create").create({ ...appInputOf(tenant), organizationId: other.organization.id }))
      ).rejects.toMatchObject({ status: 403, errorCode: ORGANIZATION_FORBIDDEN_ERROR_CODE });
    });
  });

  describe("findNewestFirst", () => {
    it("returns the active organization's apps newest first", async () => {
      const { repository, tenant, other, runIn } = await setup();
      const now = new Date();
      const older = await seedTenantApp(tenant, { createdAt: subMinutes(now, 2) });
      const newer = await seedTenantApp(tenant, { createdAt: subMinutes(now, 1) });
      await seedTenantApp(other, { createdAt: now });

      const apps = await runIn(tenant, ability => repository.accessibleBy(ability, "read").findNewestFirst());

      expect(apps.map(({ id }) => id)).toEqual([newer.id, older.id]);
    });

    it("keeps a member to the apps of the projects it was granted", async () => {
      const { repository, tenant, runIn } = await setup();
      const ungrantedProject = await seedProject({ organizationId: tenant.organization.id });
      const granted = await seedTenantApp(tenant);
      await seedTenantApp(tenant, { projectId: ungrantedProject.id });

      const apps = await runIn(tenant, ability => repository.accessibleBy(ability, "read").findNewestFirst(), {
        role: "member",
        projectScope: createProjectsScope([tenant.project.id])
      });

      expect(apps.map(({ id }) => id)).toEqual([granted.id]);
    });
  });

  describe("findById", () => {
    it("finds nothing for another organization's app", async () => {
      const { repository, tenant, other, runIn } = await setup();
      const app = await seedTenantApp(other);

      const [fromTenant, fromOther] = await Promise.all([
        runIn(tenant, ability => repository.accessibleBy(ability, "read").findById(app.id)),
        runIn(other, ability => repository.accessibleBy(ability, "read").findById(app.id))
      ]);

      expect(fromTenant).toBeUndefined();
      expect(fromOther).toMatchObject({ id: app.id });
    });
  });

  describe("lockById", () => {
    it("makes a second locker wait until the first transaction ends", async () => {
      const { repository, tenant } = await setup();
      const app = await seedTenantApp(tenant);
      const txService = container.resolve(TxService);
      const unscoped = repository.unscoped("git-deployment-builds");
      const events: string[] = [];
      let releaseFirst = () => {};
      const firstHolds = new Promise<void>(resolve => {
        releaseFirst = resolve;
      });
      let firstLocked = () => {};
      const firstHasLock = new Promise<void>(resolve => {
        firstLocked = resolve;
      });

      const first = txService.transaction(async () => {
        await unscoped.lockById(app.id);
        events.push("first locked");
        firstLocked();
        await firstHolds;
        events.push("first done");
      });
      await firstHasLock;
      const second = txService.transaction(async () => {
        const locked = await unscoped.lockById(app.id);
        events.push("second locked");
        return locked;
      });
      await new Promise(resolve => setTimeout(resolve, 200));
      releaseFirst();
      const [, locked] = await Promise.all([first, second]);

      expect(events).toEqual(["first locked", "first done", "second locked"]);
      expect(locked).toMatchObject({ id: app.id });
    });

    it("refuses a second locker with a conflict once it waited too long, leaving the first transaction untouched", async () => {
      const { repository, tenant } = await setup();
      const app = await seedTenantApp(tenant);
      const txService = container.resolve(TxService);
      const unscoped = repository.unscoped("git-deployment-builds");
      let releaseFirst = () => {};
      const firstHolds = new Promise<void>(resolve => {
        releaseFirst = resolve;
      });
      let firstLocked = () => {};
      const firstHasLock = new Promise<void>(resolve => {
        firstLocked = resolve;
      });

      const first = txService.transaction(async () => {
        const locked = await unscoped.lockById(app.id);
        firstLocked();
        await firstHolds;
        return locked;
      });
      await firstHasLock;
      const startedAt = Date.now();
      const second = await txService.transaction(() => unscoped.lockById(app.id)).catch((error: unknown) => error);
      const waitedMs = Date.now() - startedAt;
      releaseFirst();

      expect(second).toMatchObject({
        status: 409,
        errorCode: "app_busy",
        message: "Another change to this Git deployment is still in progress. Try again in a moment."
      });
      expect(isAppBusy(second)).toBe(true);
      expect(waitedMs).toBeGreaterThanOrEqual(4_500);
      expect(waitedMs).toBeLessThan(15_000);
      expect(await first).toMatchObject({ id: app.id });
    });

    it("passes on a failure that is not a lock wait", async () => {
      const { repository } = await setup();
      const txService = container.resolve(TxService);

      const failure = await txService.transaction(() => repository.unscoped("git-deployment-builds").lockById("not-a-uuid")).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect(isAppBusy(failure)).toBe(false);
    });

    it("finds nothing for another organization's app", async () => {
      const { repository, tenant, other, runIn } = await setup();
      const app = await seedTenantApp(other);
      const txService = container.resolve(TxService);

      const locked = await runIn(tenant, ability => txService.transaction(() => repository.accessibleBy(ability, "delete").lockById(app.id)));

      expect(locked).toBeUndefined();
    });
  });

  describe("countCreatedByIn", () => {
    it("counts the apps one member created in one organization, leaving out other members and other organizations", async () => {
      const { repository, tenant, other } = await setup();
      await seedTenantApp(tenant);
      await seedTenantApp(tenant);
      await seedTenantApp(other);
      await seedApp({ organizationId: tenant.organization.id, projectId: tenant.project.id, userId: other.owner.id });

      const unscoped = repository.unscoped("member-access-validation");

      expect(await unscoped.countCreatedByIn(tenant.owner.id, tenant.organization.id)).toBe(2);
      expect(await unscoped.countCreatedByIn(other.owner.id, tenant.organization.id)).toBe(1);
      expect(await unscoped.countCreatedByIn(tenant.owner.id, other.organization.id)).toBe(0);
    });
  });

  describe("countIn", () => {
    it("counts every app of one organization, whoever created it", async () => {
      const { repository, tenant, other } = await setup();
      await seedTenantApp(tenant);
      await seedApp({ organizationId: tenant.organization.id, projectId: tenant.project.id, userId: other.owner.id });
      await seedTenantApp(other);

      const unscoped = repository.unscoped("organization-deletion");

      expect(await unscoped.countIn(tenant.organization.id)).toBe(2);
      expect(await unscoped.countIn(other.organization.id)).toBe(1);
      expect(await unscoped.countIn(faker.string.uuid())).toBe(0);
    });
  });

  describe("findFollowing", () => {
    it("returns the apps of every organization that follow a repository through one of the named installations", async () => {
      const { repository, tenant, other } = await setup();
      const followedRepository = createRepositoryName();
      const [tenantInstallation, otherInstallation, unnamedInstallation] = await Promise.all([
        seedGithubInstallation({ organizationId: tenant.organization.id }),
        seedGithubInstallation({ organizationId: other.organization.id }),
        seedGithubInstallation({ organizationId: tenant.organization.id })
      ]);
      const following = [
        await seedTenantApp(tenant, { repository: followedRepository, githubInstallationId: tenantInstallation.id }),
        await seedTenantApp(other, { repository: followedRepository, githubInstallationId: otherInstallation.id })
      ];
      await seedTenantApp(tenant, { repository: followedRepository, githubInstallationId: unnamedInstallation.id });
      await seedTenantApp(tenant, { repository: followedRepository, githubInstallationId: null });
      await seedTenantApp(tenant, { repository: createRepositoryName(), githubInstallationId: tenantInstallation.id });

      const apps = await repository.unscoped("git-deployment-webhooks").findFollowing(followedRepository, [tenantInstallation.id, otherInstallation.id]);

      expect(apps.map(({ id }) => id).sort()).toEqual(following.map(({ id }) => id).sort());
    });

    it("returns nothing when no installation is named", async () => {
      const { repository, tenant } = await setup();
      const app = await seedTenantApp(tenant, { githubInstallationId: null });

      expect(await repository.unscoped("git-deployment-webhooks").findFollowing(app.repository, [])).toEqual([]);
    });
  });

  function appInputOf(tenant: Tenant): AppInput {
    return {
      userId: tenant.owner.id,
      name: faker.string.alphanumeric({ length: 12, casing: "lower" }),
      repository: createRepositoryName(),
      productionBranch: "main",
      port: 8080,
      cpu: 0.5,
      memory: "512Mi",
      storage: "1Gi"
    };
  }

  async function seedTenantApp(tenant: Tenant, overrides: Partial<Parameters<typeof seedApp>[0]> = {}) {
    return await seedApp({ organizationId: tenant.organization.id, projectId: tenant.project.id, userId: tenant.owner.id, ...overrides });
  }

  type Tenant = Awaited<ReturnType<typeof seedTenant>>;

  async function seedTenant() {
    const { user, organization, project } = await seedOrganizationWithOwner();

    return { owner: user, organization, project };
  }

  async function setup() {
    const [tenant, other] = await Promise.all([seedTenant(), seedTenant()]);
    const executionContextService = container.resolve(ExecutionContextService);
    const abilityService = container.resolve(AbilityService);

    const runIn = <R>(
      { owner, organization }: Tenant,
      run: (ability: ReturnType<AbilityService["getAbilityFor"]>) => Promise<R>,
      context: Partial<OrganizationContext> & { user?: UserOutput } = {}
    ) =>
      executionContextService.runWithContext(async () => {
        const { user = owner, ...contextOverrides } = context;
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId: organization.id, ...contextOverrides }));

        return await run(abilityService.getAbilityFor("REGULAR_USER", user));
      });

    return { repository: container.resolve(AppRepository), tenant, other, runIn };
  }
});
