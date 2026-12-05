import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { OrganizationMemberRepository } from "./organization-member.repository";

import { seedOrganization, seedOrganizationMember, seedOrganizationWithOwner, seedProject, seedProjectMember } from "@test/seeders/db/organization.seeder";
import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

describe(OrganizationMemberRepository.name, () => {
  describe("createUnlessExists", () => {
    it("adds the member once and keeps the role they were first given", async () => {
      const { repository, organization, user } = await setup();

      const created = await repository.createUnlessExists({ organizationId: organization.id, userId: user.id, role: "owner" });
      const repeated = await repository.createUnlessExists({ organizationId: organization.id, userId: user.id, role: "member" });

      expect(created).toMatchObject({ organizationId: organization.id, userId: user.id, role: "owner" });
      expect(repeated).toBeUndefined();
      expect(await repository.find({ organizationId: organization.id, userId: user.id })).toEqual([created]);
    });

    it("limits a member added without a project access to their project grants", async () => {
      const { repository, organization, user } = await setup();

      const created = await repository.createUnlessExists({ organizationId: organization.id, userId: user.id, role: "member" });

      expect(created).toMatchObject({ role: "member", projectAccess: "selected" });
    });
  });

  describe("findAllWithUsers", () => {
    it("lists each member with their stored project access and the number of live projects they are granted", async () => {
      const { repository, organization, user } = await setup();
      await seedOrganizationMember({ organizationId: organization.id, userId: user.id, role: "owner", projectAccess: "all" });
      const member = await seedUser({ userId: faker.string.uuid() });
      await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "member" });
      const live = await seedProject({ organizationId: organization.id });
      const deleted = await seedProject({ organizationId: organization.id, deletedAt: new Date() });
      const { organization: elsewhere, project: elsewhereProject } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: elsewhere.id, userId: member.id, role: "member" });
      await seedProjectMember({ organizationId: organization.id, projectId: live.id, userId: member.id });
      await seedProjectMember({ organizationId: organization.id, projectId: deleted.id, userId: member.id });
      await seedProjectMember({ organizationId: elsewhere.id, projectId: elsewhereProject.id, userId: member.id });

      const members = await repository.findAllWithUsers(organization.id);

      expect(members).toEqual([
        expect.objectContaining({ userId: user.id, role: "owner", projectAccess: "all", projectCount: 0 }),
        expect.objectContaining({ userId: member.id, role: "member", projectAccess: "selected", projectCount: 1 })
      ]);
    });
  });

  describe("findWithAccessToEveryProject", () => {
    it("lists the members and viewers of the organization who reach every project, oldest first", async () => {
      const { repository, organization } = await setup();
      const [member, viewer, selectedMember, admin, outsider] = await Promise.all(
        Array.from({ length: 5 }, () => seedUser({ userId: faker.string.uuid(), email: faker.internet.email() }))
      );
      await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "member", projectAccess: "all" });
      await seedOrganizationMember({ organizationId: organization.id, userId: viewer.id, role: "viewer", projectAccess: "all" });
      await seedOrganizationMember({ organizationId: organization.id, userId: selectedMember.id, role: "member", projectAccess: "selected" });
      await seedOrganizationMember({ organizationId: organization.id, userId: admin.id, role: "admin", projectAccess: "all" });
      const { organization: elsewhere } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: elsewhere.id, userId: outsider.id, role: "member", projectAccess: "all" });

      const members = await repository.findWithAccessToEveryProject(organization.id);

      expect(members).toEqual([
        expect.objectContaining({ userId: member.id, role: "member", username: member.username, email: member.email }),
        expect.objectContaining({ userId: viewer.id, role: "viewer" })
      ]);
    });
  });

  describe("lockOwners", () => {
    it("returns the owners of the organization and nobody else", async () => {
      const { repository, txService, organization, user } = await setup();
      const owner = await seedOrganizationMember({ organizationId: organization.id, userId: user.id, role: "owner" });
      const admin = await seedUser();
      await seedOrganizationMember({ organizationId: organization.id, userId: admin.id, role: "admin" });
      await seedOrganizationWithOwner();

      const owners = await txService.transaction(() => repository.lockOwners(organization.id));

      expect(owners).toEqual([owner]);
    });

    it("refuses to lock outside a transaction", async () => {
      const { repository, organization } = await setup();

      await expect(repository.lockOwners(organization.id)).rejects.toThrow(/inside a transaction/);
    });
  });

  describe("findOwners", () => {
    it("lists the users who own the organization, oldest member first, and nobody else", async () => {
      const { repository, organization, user } = await setup();
      await seedOrganizationMember({ organizationId: organization.id, userId: user.id, role: "owner" });
      const secondOwner = await seedUser();
      await seedOrganizationMember({ organizationId: organization.id, userId: secondOwner.id, role: "owner" });
      const admin = await seedUser();
      await seedOrganizationMember({ organizationId: organization.id, userId: admin.id, role: "admin" });
      await seedOrganizationWithOwner();

      const owners = await repository.findOwners(organization.id);

      expect(owners.map(({ id }) => id)).toEqual([user.id, secondOwner.id]);
    });
  });

  describe("findMemberUser", () => {
    it("finds the user while they are a member of the organization", async () => {
      const { repository, organization, user } = await setup();
      await seedOrganizationMember({ organizationId: organization.id, userId: user.id });

      expect(await repository.findMemberUser(organization.id, user.id)).toMatchObject({ id: user.id, email: user.email });
    });

    it("finds nobody for a user who only belongs to another organization", async () => {
      const { repository, organization } = await setup();
      const { user: foreignMember } = await seedOrganizationWithOwner();

      expect(await repository.findMemberUser(organization.id, foreignMember.id)).toBeUndefined();
    });
  });

  describe("findEmailsOfMembers", () => {
    it("returns the given addresses that belong to members of the organization, ignoring case", async () => {
      const { repository, organization } = await setup();
      const member = await seedUser({ userId: faker.string.uuid(), email: "Jane.Member@Example.com" });
      await seedOrganizationMember({ organizationId: organization.id, userId: member.id });
      await seedUser({ userId: faker.string.uuid(), email: "joe@example.com" });
      const { user: foreignMember } = await seedOrganizationWithOwner({ user: { email: "ann@example.com" } });

      const emails = await repository.findEmailsOfMembers(organization.id, ["jane.member@example.com", "joe@example.com", foreignMember.email!]);

      expect(emails).toEqual(["jane.member@example.com"]);
    });
  });

  describe("lockTeamsOwnedOnlyBy", () => {
    it("names the live teams the user is the only owner of, oldest first", async () => {
      const { repository, txService, user, organization } = await setup();
      await seedOrganizationMember({ organizationId: organization.id, userId: user.id, role: "owner" });
      const newer = await seedOrganization({ createdAt: new Date(organization.createdAt.getTime() + 1000) });
      await seedOrganizationMember({ organizationId: newer.id, userId: user.id, role: "owner" });
      const { organization: coOwned } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: coOwned.id, userId: user.id, role: "owner" });
      const { organization: administered } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: administered.id, userId: user.id, role: "admin" });
      const personal = await seedOrganization({ type: "personal", createdByUserId: user.id });
      await seedOrganizationMember({ organizationId: personal.id, userId: user.id, role: "owner" });
      const deleted = await seedOrganization({ deletedAt: new Date() });
      await seedOrganizationMember({ organizationId: deleted.id, userId: user.id, role: "owner" });

      const teams = await txService.transaction(() => repository.lockTeamsOwnedOnlyBy(user.id));

      expect(teams).toEqual([
        { id: organization.id, name: organization.name },
        { id: newer.id, name: newer.name }
      ]);
    });

    it("names no team for a user who owns none", async () => {
      const { repository, user, organization } = await setup();
      await seedOrganizationMember({ organizationId: organization.id, userId: user.id, role: "billing" });

      await expect(repository.lockTeamsOwnedOnlyBy(user.id)).resolves.toEqual([]);
    });

    it("reads every organization whichever one the request is acting in", async () => {
      const { repository, user, organization } = await setup();
      await seedOrganizationMember({ organizationId: organization.id, userId: user.id, role: "owner" });
      const { organization: active } = await seedOrganizationWithOwner();
      const executionContextService = container.resolve(ExecutionContextService);

      const teams = await executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId: active.id }));
        return await repository.lockTeamsOwnedOnlyBy(user.id);
      });

      expect(teams).toEqual([{ id: organization.id, name: organization.name }]);
    });
  });

  describe("findActiveMembership", () => {
    it("finds the user's membership with its project access by organization id, by slug and as their personal organization", async () => {
      const { repository, user, organization } = await setup();
      const member = await seedOrganizationMember({ organizationId: organization.id, userId: user.id, role: "viewer", projectAccess: "all" });
      const personal = await seedOrganization({ type: "personal", createdByUserId: user.id });
      await seedOrganizationMember({ organizationId: personal.id, userId: user.id, role: "owner" });

      expect(await repository.findActiveMembership(user.id, { id: organization.id })).toEqual({ role: member.role, projectAccess: "all", organization });
      expect(await repository.findActiveMembership(user.id, { slug: organization.slug })).toEqual({
        role: member.role,
        projectAccess: "all",
        organization
      });
      expect(await repository.findActiveMembership(user.id, { type: "personal" })).toEqual({
        role: "owner",
        projectAccess: "selected",
        organization: personal
      });
    });

    it("finds the user's membership by a value that is either the organization id or its slug", async () => {
      const { repository, user, organization } = await setup();
      await seedOrganizationMember({ organizationId: organization.id, userId: user.id, role: "admin" });
      const uuidSlugged = await seedOrganization({ slug: faker.string.uuid() });
      await seedOrganizationMember({ organizationId: uuidSlugged.id, userId: user.id, role: "viewer" });

      expect(await repository.findActiveMembership(user.id, { idOrSlug: organization.id })).toMatchObject({ role: "admin", organization });
      expect(await repository.findActiveMembership(user.id, { idOrSlug: uuidSlugged.slug })).toMatchObject({ role: "viewer", organization: uuidSlugged });
    });

    it("finds nothing in an organization the user does not belong to", async () => {
      const { repository, user } = await setup();
      const { organization } = await seedOrganizationWithOwner();

      expect(await repository.findActiveMembership(user.id, { id: organization.id })).toBeUndefined();
      expect(await repository.findActiveMembership(user.id, { slug: organization.slug })).toBeUndefined();
    });

    it("finds nothing in a deleted organization", async () => {
      const { repository, user } = await setup();
      const deleted = await seedOrganization({ createdByUserId: user.id, deletedAt: new Date() });
      await seedOrganizationMember({ organizationId: deleted.id, userId: user.id, role: "owner" });

      expect(await repository.findActiveMembership(user.id, { id: deleted.id })).toBeUndefined();
    });

    it("finds no personal organization the user is only a member of", async () => {
      const { repository, user } = await setup();
      const { organization: othersPersonal } = await seedOrganizationWithOwner({ type: "personal" });
      await seedOrganizationMember({ organizationId: othersPersonal.id, userId: user.id });

      expect(await repository.findActiveMembership(user.id, { type: "personal" })).toBeUndefined();
    });
  });

  describe("findActiveMemberships", () => {
    it("lists the user's live organizations, personal first then oldest first", async () => {
      const { repository, user, organization } = await setup();
      await seedOrganizationMember({ organizationId: organization.id, userId: user.id, role: "admin" });
      const newer = await seedOrganization({ createdAt: new Date(organization.createdAt.getTime() + 1000) });
      await seedOrganizationMember({ organizationId: newer.id, userId: user.id, role: "billing" });
      const personal = await seedOrganization({ type: "personal", createdByUserId: user.id, createdAt: new Date(organization.createdAt.getTime() + 2000) });
      await seedOrganizationMember({ organizationId: personal.id, userId: user.id, role: "owner" });
      const deleted = await seedOrganization({ deletedAt: new Date() });
      await seedOrganizationMember({ organizationId: deleted.id, userId: user.id });
      await seedOrganizationWithOwner();

      expect(await repository.findActiveMemberships(user.id)).toEqual([
        expect.objectContaining({ role: "owner", organization: personal }),
        expect.objectContaining({ role: "admin", organization }),
        expect.objectContaining({ role: "billing", organization: newer })
      ]);
    });
  });

  async function setup() {
    const repository = container.resolve(OrganizationMemberRepository);
    const txService = container.resolve(TxService);
    const user = await seedUser({ userId: faker.string.uuid() });
    const organization = await seedOrganization({ createdByUserId: user.id });

    return { repository, txService, user, organization };
  }
});
