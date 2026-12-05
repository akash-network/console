import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { container } from "tsyringe";

import { AbilityService } from "@src/auth/services/ability/ability.service";
import type { ApiPgDatabase } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TxService } from "@src/core/services/tx/tx.service";
import type { OrganizationContext } from "@src/organization/types/organization-context";
import type { UserOutput } from "@src/user/repositories";
import { ProjectMemberRepository } from "./project-member.repository";

import { seedOrganizationMember, seedOrganizationWithOwner, seedProject, seedProjectMember } from "@test/seeders/db/organization.seeder";
import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { createOrganizationContext, createProjectsScope } from "@test/seeders/organization-context.seeder";

describe(ProjectMemberRepository.name, () => {
  describe("createManyUnlessExist", () => {
    it("grants every project the user does not hold yet and skips the ones they already hold", async () => {
      const { repository, organization, project, member } = await setup();
      const other = await seedProject({ organizationId: organization.id });
      await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id, role: "viewer" });

      const created = await repository.createManyUnlessExist([
        { organizationId: organization.id, projectId: project.id, userId: member.id, role: "admin" },
        { organizationId: organization.id, projectId: other.id, userId: member.id, role: "member" }
      ]);

      expect(created).toEqual([expect.objectContaining({ projectId: other.id, userId: member.id, role: "member" })]);
      expect(await repository.find({ userId: member.id, projectId: project.id })).toEqual([expect.objectContaining({ role: "viewer" })]);
      expect(await repository.count({ userId: member.id })).toBe(2);
    });

    it("creates nothing for an empty list", async () => {
      const { repository, member } = await setup();

      expect(await repository.createManyUnlessExist([])).toEqual([]);
      expect(await repository.count({ userId: member.id })).toBe(0);
    });
  });

  describe("createUnlessExists", () => {
    it("keeps a single grant when the same access is granted twice at once", async () => {
      const { repository, txService, organization, project, member } = await setup();
      const grant = { organizationId: organization.id, projectId: project.id, userId: member.id };

      const results = await Promise.all([
        txService.transaction(() => repository.createUnlessExists({ ...grant, role: "member" })),
        txService.transaction(() => repository.createUnlessExists({ ...grant, role: "viewer" }))
      ]);

      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await grantRowsOf(member.id)).toEqual([expect.objectContaining({ ...grant, role: results.find(Boolean)?.role })]);
    });

    it("grants the same user several projects", async () => {
      const { repository, organization, project, member } = await setup();
      const other = await seedProject({ organizationId: organization.id });

      await repository.createUnlessExists({ organizationId: organization.id, projectId: project.id, userId: member.id, role: "member" });
      await repository.createUnlessExists({ organizationId: organization.id, projectId: other.id, userId: member.id, role: "viewer" });

      expect(await grantRowsOf(member.id)).toHaveLength(2);
    });
  });

  describe("replaceGrantsOf", () => {
    it("removes the grants not given, changes the role of the given ones and creates the missing ones", async () => {
      const { repository, organization, project, member } = await setup();
      const dropped = await seedProject({ organizationId: organization.id });
      const added = await seedProject({ organizationId: organization.id });
      const kept = await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id, role: "viewer" });
      await seedProjectMember({ organizationId: organization.id, projectId: dropped.id, userId: member.id, role: "member" });

      await repository.replaceGrantsOf({ organizationId: organization.id, userId: member.id }, [
        { projectId: project.id, role: "admin" },
        { projectId: added.id, role: "member" }
      ]);

      const grants = await grantRowsOf(member.id);
      expect(grants).toHaveLength(2);
      expect(grants).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: kept.id, projectId: project.id, role: "admin" }),
          expect.objectContaining({ organizationId: organization.id, projectId: added.id, role: "member" })
        ])
      );
    });

    it("leaves the grants of other people and of other organizations alone", async () => {
      const { repository, organization, project, member } = await setup();
      const colleague = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email() });
      await seedOrganizationMember({ organizationId: organization.id, userId: colleague.id, role: "member" });
      const colleagueGrant = await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: colleague.id, role: "viewer" });
      const { organization: elsewhere, project: elsewhereProject } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: elsewhere.id, userId: member.id, role: "member" });
      const elsewhereGrant = await seedProjectMember({ organizationId: elsewhere.id, projectId: elsewhereProject.id, userId: member.id, role: "viewer" });

      await repository.replaceGrantsOf({ organizationId: organization.id, userId: member.id }, [{ projectId: project.id, role: "member" }]);

      const grants = await grantRowsOf(member.id);
      expect(await grantRowsOf(colleague.id)).toEqual([colleagueGrant]);
      expect(grants).toHaveLength(2);
      expect(grants).toEqual(
        expect.arrayContaining([elsewhereGrant, expect.objectContaining({ organizationId: organization.id, projectId: project.id, role: "member" })])
      );
    });
  });

  describe("deleteGrantsBelowAdminOf", () => {
    it("removes the member and viewer grants of the user in the organization and keeps the admin ones and the ones elsewhere", async () => {
      const { repository, organization, project, member } = await setup();
      const administered = await seedProject({ organizationId: organization.id });
      const viewed = await seedProject({ organizationId: organization.id });
      await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id, role: "member" });
      await seedProjectMember({ organizationId: organization.id, projectId: viewed.id, userId: member.id, role: "viewer" });
      const adminGrant = await seedProjectMember({ organizationId: organization.id, projectId: administered.id, userId: member.id, role: "admin" });
      const { organization: elsewhere, project: elsewhereProject } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: elsewhere.id, userId: member.id, role: "viewer" });
      const elsewhereGrant = await seedProjectMember({ organizationId: elsewhere.id, projectId: elsewhereProject.id, userId: member.id, role: "member" });

      await repository.deleteGrantsBelowAdminOf({ organizationId: organization.id, userId: member.id });

      const grants = await grantRowsOf(member.id);
      expect(grants).toHaveLength(2);
      expect(grants).toEqual(expect.arrayContaining([adminGrant, elsewhereGrant]));
    });
  });

  describe("findLiveGrantsOf", () => {
    it("lists the user's grants on live projects of the organization, oldest first, whatever their organization role", async () => {
      const { repository, organization, project, member } = await setup();
      const deleted = await seedProject({ organizationId: organization.id, deletedAt: new Date() });
      const later = await seedProject({ organizationId: organization.id });
      const { organization: other, project: otherProject } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: other.id, userId: member.id, role: "member" });
      await container
        .resolve<ApiPgDatabase>(POSTGRES_DB)
        .update(resolveTable("OrganizationMembers"))
        .set({ role: "admin" })
        .where(eq(resolveTable("OrganizationMembers").userId, member.id));
      await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id, role: "admin", createdAt: new Date("2026-01-01") });
      await seedProjectMember({ organizationId: organization.id, projectId: later.id, userId: member.id, role: "viewer", createdAt: new Date("2026-02-01") });
      await seedProjectMember({ organizationId: organization.id, projectId: deleted.id, userId: member.id });
      await seedProjectMember({ organizationId: other.id, projectId: otherProject.id, userId: member.id });

      expect(await repository.findLiveGrantsOf(organization.id, member.id)).toEqual([
        { projectId: project.id, role: "admin" },
        { projectId: later.id, role: "viewer" }
      ]);
    });
  });

  describe("findOfLiveProjects", () => {
    it("returns the grants of a project with the grantee's username and email, oldest first", async () => {
      const { repository, organization, project, member } = await setup();
      const colleague = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email() });
      await seedOrganizationMember({ organizationId: organization.id, userId: colleague.id, role: "viewer" });
      const first = await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id, createdAt: new Date("2026-01-01") });
      const second = await seedProjectMember({
        organizationId: organization.id,
        projectId: project.id,
        userId: colleague.id,
        role: "viewer",
        createdAt: new Date("2026-02-01")
      });
      const other = await seedProject({ organizationId: organization.id });
      await seedProjectMember({ organizationId: organization.id, projectId: other.id, userId: member.id });

      const grants = await repository.findOfLiveProjects({ projectId: project.id });

      expect(grants).toEqual([
        { ...first, username: member.username, email: member.email },
        { ...second, username: colleague.username, email: colleague.email }
      ]);
    });

    it("leaves out the grants held by people whose organization role is neither member nor viewer", async () => {
      const { repository, organization, project, member } = await setup();
      const kept = await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id });
      for (const role of ["owner", "admin", "billing"] as const) {
        const holder = await seedUser({ userId: faker.string.uuid() });
        await seedOrganizationMember({ organizationId: organization.id, userId: holder.id, role });
        await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: holder.id });
      }

      const grants = await repository.findOfLiveProjects({ projectId: project.id });

      expect(grants.map(({ id }) => id)).toEqual([kept.id]);
    });

    it("finds a grant by id and leaves out the grants of deleted projects", async () => {
      const { repository, organization, member } = await setup();
      const deleted = await seedProject({ organizationId: organization.id, deletedAt: new Date() });
      const live = await seedProject({ organizationId: organization.id });
      const onDeleted = await seedProjectMember({ organizationId: organization.id, projectId: deleted.id, userId: member.id });
      const onLive = await seedProjectMember({ organizationId: organization.id, projectId: live.id, userId: member.id });

      expect(await repository.findOfLiveProjects({ id: onDeleted.id })).toEqual([]);
      expect(await repository.findOfLiveProjects({ id: onLive.id })).toEqual([expect.objectContaining({ id: onLive.id })]);
    });

    it("shows a member only the grants of the projects it reaches, inside the active organization", async () => {
      const { repository, organization, project, member, runIn } = await setup();
      const hidden = await seedProject({ organizationId: organization.id });
      const reached = await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id });
      await seedProjectMember({ organizationId: organization.id, projectId: hidden.id, userId: member.id });
      const { organization: foreign, project: foreignProject } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: foreign.id, userId: member.id, role: "member" });
      await seedProjectMember({ organizationId: foreign.id, projectId: foreignProject.id, userId: member.id });

      const grantsByProject = await runIn(
        { user: member, organizationId: organization.id, role: "member", projectScope: createProjectsScope([project.id]) },
        ability =>
          Promise.all([project, hidden, foreignProject].map(({ id }) => repository.accessibleBy(ability, "read").findOfLiveProjects({ projectId: id })))
      );

      expect(grantsByProject.map(grants => grants.map(({ id }) => id))).toEqual([[reached.id], [], []]);
    });
  });

  describe("when the member leaves the organization", () => {
    it("drops every grant they held in it and keeps the ones they hold elsewhere", async () => {
      const { organization, project, member } = await setup();
      const other = await seedProject({ organizationId: organization.id });
      await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id });
      await seedProjectMember({ organizationId: organization.id, projectId: other.id, userId: member.id });
      const { organization: elsewhere, project: elsewhereProject } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: elsewhere.id, userId: member.id, role: "viewer" });
      const kept = await seedProjectMember({ organizationId: elsewhere.id, projectId: elsewhereProject.id, userId: member.id });
      const members = resolveTable("OrganizationMembers");

      await container
        .resolve<ApiPgDatabase>(POSTGRES_DB)
        .delete(members)
        .where(and(eq(members.organizationId, organization.id), eq(members.userId, member.id)));

      expect(await grantRowsOf(member.id)).toEqual([kept]);
    });
  });

  async function grantRowsOf(userId: string) {
    const grants = resolveTable("ProjectMembers");

    return await container.resolve<ApiPgDatabase>(POSTGRES_DB).select().from(grants).where(eq(grants.userId, userId));
  }

  async function setup() {
    const repository = container.resolve(ProjectMemberRepository);
    const txService = container.resolve(TxService);
    const { organization } = await seedOrganizationWithOwner();
    const project = await seedProject({ organizationId: organization.id });
    const member = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email() });
    await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "member" });
    const executionContextService = container.resolve(ExecutionContextService);
    const abilityService = container.resolve(AbilityService);

    const runIn = <R>(
      { user: caller, ...context }: Partial<OrganizationContext> & { user: UserOutput },
      run: (ability: ReturnType<AbilityService["getAbilityFor"]>) => Promise<R>
    ) =>
      executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext(context));
        return await run(abilityService.getAbilityFor("REGULAR_USER", caller));
      });

    return { repository, txService, organization, project, member, runIn };
  }
});
