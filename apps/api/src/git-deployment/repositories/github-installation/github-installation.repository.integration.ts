import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";

import type { ApiPgDatabase } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { GithubInstallationRepository } from "./github-installation.repository";

import { createGithubInstallationId, seedGithubInstallation } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

describe(GithubInstallationRepository.name, () => {
  describe("connect", () => {
    it("connects an installation to the active organization", async () => {
      const { repository, tenant, runIn } = await setup();
      const installationId = createGithubInstallationId();

      const installation = await runIn(tenant, () =>
        repository.connect({ installationId, accountLogin: "acme", accountType: "Organization", userId: tenant.owner.id })
      );

      expect(installation).toMatchObject({
        organizationId: tenant.organization.id,
        userId: tenant.owner.id,
        installationId,
        accountLogin: "acme",
        accountType: "Organization",
        removedAt: null
      });
    });

    it("brings a removed installation back as the same row with the newest account details", async () => {
      const { repository, tenant, runIn } = await setup();
      const removed = await seedGithubInstallation({ organizationId: tenant.organization.id, accountLogin: "old-login", removedAt: new Date() });
      const reconnectingUser = await seedUser();

      const installation = await runIn(tenant, () =>
        repository.connect({ installationId: removed.installationId, accountLogin: "new-login", accountType: "User", userId: reconnectingUser.id })
      );

      expect(installation).toMatchObject({ id: removed.id, accountLogin: "new-login", accountType: "User", userId: reconnectingUser.id, removedAt: null });
    });

    it("connects one GitHub installation to two organizations as a row each", async () => {
      const { repository, tenant, other, runIn, findByInstallationId } = await setup();
      const installationId = createGithubInstallationId();
      const account = { installationId, accountLogin: "acme", accountType: "Organization" };

      const [inTenant, inOther] = await Promise.all([
        runIn(tenant, () => repository.connect({ ...account, userId: tenant.owner.id })),
        runIn(other, () => repository.connect({ ...account, userId: other.owner.id }))
      ]);

      expect(inTenant.id).not.toBe(inOther.id);
      expect((await findByInstallationId(installationId)).map(({ organizationId }) => organizationId).sort()).toEqual(
        [tenant.organization.id, other.organization.id].sort()
      );
    });

    it("keeps one row when two connections of the same installation race", async () => {
      const { repository, tenant, runIn, findByInstallationId } = await setup();
      const account = { installationId: createGithubInstallationId(), accountLogin: "acme", accountType: "Organization", userId: tenant.owner.id };

      const [first, second] = await Promise.all([runIn(tenant, () => repository.connect(account)), runIn(tenant, () => repository.connect(account))]);

      expect(first.id).toBe(second.id);
      expect(await findByInstallationId(account.installationId)).toHaveLength(1);
    });

    it("refuses an installation connected outside any organization", async () => {
      const { repository, tenant } = await setup();

      await expect(
        repository.connect({ installationId: createGithubInstallationId(), accountLogin: "acme", accountType: "Organization", userId: tenant.owner.id })
      ).rejects.toThrow("A GithubInstallation must belong to an organization");
    });
  });

  describe("findConnected", () => {
    it("lists the active organization's connected installations by account name", async () => {
      const { repository, tenant, other, runIn } = await setup();
      const zeta = await seedGithubInstallation({ organizationId: tenant.organization.id, accountLogin: "zeta" });
      const alpha = await seedGithubInstallation({ organizationId: tenant.organization.id, accountLogin: "alpha" });
      await seedGithubInstallation({ organizationId: tenant.organization.id, accountLogin: "beta", removedAt: new Date() });
      await seedGithubInstallation({ organizationId: other.organization.id, accountLogin: "gamma" });

      const installations = await runIn(tenant, () => repository.findConnected());

      expect(installations.map(({ id }) => id)).toEqual([alpha.id, zeta.id]);
    });
  });

  describe("findConnectedById", () => {
    it("finds a connected installation of the active organization", async () => {
      const { repository, tenant, runIn } = await setup();
      const installation = await seedGithubInstallation({ organizationId: tenant.organization.id });

      expect(await runIn(tenant, () => repository.findConnectedById(installation.id))).toEqual(installation);
    });

    it("finds nothing for a removed installation or for another organization's", async () => {
      const { repository, tenant, other, runIn } = await setup();
      const removed = await seedGithubInstallation({ organizationId: tenant.organization.id, removedAt: new Date() });
      const othersInstallation = await seedGithubInstallation({ organizationId: other.organization.id });

      const [removedLookup, othersLookup] = await Promise.all([
        runIn(tenant, () => repository.findConnectedById(removed.id)),
        runIn(tenant, () => repository.findConnectedById(othersInstallation.id))
      ]);

      expect([removedLookup, othersLookup]).toEqual([undefined, undefined]);
    });
  });

  describe("findByInstallationIdAcrossOrganizations", () => {
    it("finds the installation in every organization it is connected to, removed or not", async () => {
      const { repository, tenant, other } = await setup();
      const installationId = createGithubInstallationId();
      const rows = await Promise.all([
        seedGithubInstallation({ organizationId: tenant.organization.id, installationId }),
        seedGithubInstallation({ organizationId: other.organization.id, installationId, removedAt: new Date() })
      ]);
      await seedGithubInstallation({ organizationId: tenant.organization.id });

      const found = await repository.unscoped("git-deployment-webhooks").findByInstallationIdAcrossOrganizations(installationId);

      expect(found.map(({ id }) => id).sort()).toEqual(rows.map(({ id }) => id).sort());
    });
  });

  describe("markRemovedAcrossOrganizations", () => {
    it("marks the installation removed in every organization and leaves other installations connected", async () => {
      const { repository, tenant, other, findByInstallationId } = await setup();
      const installationId = createGithubInstallationId();
      await seedGithubInstallation({ organizationId: tenant.organization.id, installationId });
      await seedGithubInstallation({ organizationId: other.organization.id, installationId });
      const untouched = await seedGithubInstallation({ organizationId: tenant.organization.id });

      await repository.unscoped("git-deployment-webhooks").markRemovedAcrossOrganizations(installationId);

      expect((await findByInstallationId(installationId)).map(({ removedAt }) => removedAt)).toEqual([expect.any(Date), expect.any(Date)]);
      expect(await findByInstallationId(untouched.installationId)).toEqual([untouched]);
    });
  });

  type Tenant = Awaited<ReturnType<typeof seedTenant>>;

  async function seedTenant() {
    const { user, organization } = await seedOrganizationWithOwner();

    return { owner: user, organization };
  }

  async function setup() {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const installationsTable = resolveTable("GithubInstallations");
    const executionContextService = container.resolve(ExecutionContextService);
    const [tenant, other] = await Promise.all([seedTenant(), seedTenant()]);

    const runIn = <R>({ organization }: Tenant, run: () => Promise<R>) =>
      executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId: organization.id }));

        return await run();
      });

    async function findByInstallationId(installationId: string) {
      return await db.select().from(installationsTable).where(eq(installationsTable.installationId, installationId));
    }

    return { repository: container.resolve(GithubInstallationRepository), tenant, other, runIn, findByInstallationId };
  }
});
