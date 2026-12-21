import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { container } from "tsyringe";

import { AbilityService } from "@src/auth/services/ability/ability.service";
import { SyncStripeCustomerEmailHandler } from "@src/billing/services/customer-email-sync/sync-stripe-customer-email.handler";
import { type ApiPgDatabase, JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TxService } from "@src/core/services/tx/tx.service";
import type { OrganizationRole } from "@src/organization/model-schemas/organization-member/organization-member.schema";
import { OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";
import {
  StopTeamAlertsToDepartedMember,
  StopTeamAlertsToDepartedMemberHandler
} from "@src/organization/services/departed-member-alerts/stop-team-alerts-to-departed-member.handler";
import { OrganizationActivityService } from "@src/organization/services/organization-activity/organization-activity.service";
import type { UserOutput } from "@src/user/repositories";
import {
  LAST_OWNER_ERROR_CODE,
  OrganizationMemberService,
  OWNER_CANNOT_LEAVE_ERROR_CODE,
  OWNER_ROLE_RESTRICTED_ERROR_CODE,
  type RequestOrigin
} from "./organization-member.service";

import { seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedApp } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationMember, seedOrganizationWithOwner, seedProject, seedProjectMember } from "@test/seeders/db/organization.seeder";
import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";
import { findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const SESSION: RequestOrigin = { authMethod: "bearer" };

const jobWorkers = useJobWorkers(() => [container.resolve(StopTeamAlertsToDepartedMemberHandler), container.resolve(SyncStripeCustomerEmailHandler)]);

describe(OrganizationMemberService.name, () => {
  describe("assertAnotherOwnerRemains", () => {
    it("lets exactly one of two concurrent demotions of the last two owners through", async () => {
      const { service, repository, txService, organization, owners } = await setup();

      const outcomes = await Promise.allSettled(
        owners.map(owner =>
          txService.transaction(async () => {
            await service.assertAnotherOwnerRemains(organization.id, owner.membership.userId);
            await delay(100);
            await repository.updateBy({ organizationId: organization.id, userId: owner.membership.userId }, { role: "member" });
          })
        )
      );

      expect(outcomes.map(outcome => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(outcomes.find(outcome => outcome.status === "rejected")).toMatchObject({
        reason: expect.objectContaining({ status: 409, errorCode: LAST_OWNER_ERROR_CODE })
      });
      expect(await repository.count({ organizationId: organization.id, role: "owner" })).toBe(1);
    });

    it("lets an owner step down while another owner stays", async () => {
      const { service, repository, txService, organization, owners } = await setup();

      await txService.transaction(async () => {
        await service.assertAnotherOwnerRemains(organization.id, owners[0].membership.userId);
        await repository.updateBy({ organizationId: organization.id, userId: owners[0].membership.userId }, { role: "member" });
      });

      expect(await repository.count({ organizationId: organization.id, role: "owner" })).toBe(1);
    });

    it("refuses to let the last owner step down", async () => {
      const { service, repository, txService, organization, owners } = await setup();
      await repository.updateBy({ organizationId: organization.id, userId: owners[0].membership.userId }, { role: "member" });

      await expect(txService.transaction(() => service.assertAnotherOwnerRemains(organization.id, owners[1].membership.userId))).rejects.toMatchObject({
        status: 409,
        errorCode: LAST_OWNER_ERROR_CODE
      });
    });
  });

  describe("update", () => {
    it("keeps the last owner when the last two owners step down at the same time", async () => {
      const { service, repository, txService, organization, owners, runAs } = await setup();

      const first = txService.transaction(async () => {
        await runAs(owners[0].user, "owner", () => service.update(owners[0].membership.id, { role: "admin" }, SESSION));
        await delay(200);
      });
      await delay(50);
      const second = runAs(owners[1].user, "owner", () => service.update(owners[1].membership.id, { role: "admin" }, SESSION));

      await expect(first).resolves.toBeUndefined();
      await expect(second).rejects.toMatchObject({ status: 409, errorCode: LAST_OWNER_ERROR_CODE });
      expect(await repository.findById(owners[1].membership.id)).toMatchObject({ role: "owner" });
      expect(await repository.count({ organizationId: organization.id, role: "owner" })).toBe(1);
    });

    it("keeps an owner when the last two owners demote each other at the same time", async () => {
      const { service, repository, txService, organization, owners, runAs } = await setup();

      const first = txService.transaction(async () => {
        await runAs(owners[0].user, "owner", () => service.update(owners[1].membership.id, { role: "admin" }, SESSION));
        await delay(200);
      });
      await delay(50);
      const second = runAs(owners[1].user, "owner", () => service.update(owners[0].membership.id, { role: "admin" }, SESSION));

      await expect(first).resolves.toBeUndefined();
      await expect(second).rejects.toMatchObject({ status: 403, errorCode: OWNER_ROLE_RESTRICTED_ERROR_CODE });
      expect(await repository.findById(owners[0].membership.id)).toMatchObject({ role: "owner" });
      expect(await repository.count({ organizationId: organization.id, role: "owner" })).toBe(1);
    });

    it("changes the role, the project access and the grants together and records the change", async () => {
      const { service, repository, organization, project, owners, runAs } = await setup();
      const { member, membership, otherProject } = await seedMemberOnSpecificProjects({ organizationId: organization.id, projectId: project.id });

      await runAs(owners[0].user, "owner", () =>
        service.update(membership.id, { role: "viewer", projectAccess: "selected", projectGrants: [{ projectId: otherProject.id, role: "admin" }] }, SESSION)
      );

      expect(await repository.findById(membership.id)).toMatchObject({ role: "viewer", projectAccess: "selected" });
      expect(await grantsOf(organization.id, member.id)).toEqual([{ projectId: otherProject.id, role: "admin" }]);
      expect(await activitiesOf(organization.id)).toEqual([
        expect.objectContaining({
          actorUserId: owners[0].user.id,
          payload: { userId: member.id, username: member.username, role: "viewer", projectAccess: "selected" }
        })
      ]);
    });

    it("leaves the role, the project access and the grants as they were when recording the change fails", async () => {
      const { service, repository, organization, project, owners, runAs } = await setup();
      const { member, membership, otherProject } = await seedMemberOnSpecificProjects({ organizationId: organization.id, projectId: project.id });
      vi.spyOn(container.resolve(OrganizationActivityService), "record").mockRejectedValueOnce(new Error("activity store unavailable"));

      await expect(
        runAs(owners[0].user, "owner", () =>
          service.update(membership.id, { role: "viewer", projectAccess: "selected", projectGrants: [{ projectId: otherProject.id, role: "admin" }] }, SESSION)
        )
      ).rejects.toThrow("activity store unavailable");

      expect(await repository.findById(membership.id)).toMatchObject({ role: "member", projectAccess: "selected" });
      expect(await grantsOf(organization.id, member.id)).toEqual([{ projectId: project.id, role: "member" }]);
      expect(await activitiesOf(organization.id)).toEqual([]);
    });

    it("refuses to let an admin promote a member to owner", async () => {
      const { service, repository, organization, runAs } = await setup();
      const [admin, member] = await Promise.all([seedUser(), seedUser()]);
      await seedOrganizationMember({ organizationId: organization.id, userId: admin.id, role: "admin" });
      const membership = await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "member" });

      await expect(runAs(admin, "admin", () => service.update(membership.id, { role: "owner" }, SESSION))).rejects.toMatchObject({
        status: 403,
        errorCode: OWNER_ROLE_RESTRICTED_ERROR_CODE
      });
      expect(await repository.findById(membership.id)).toMatchObject({ role: "member" });
    });
  });

  describe("removeMember", () => {
    it("keeps an owner when the last two owners remove each other at the same time", async () => {
      const { service, repository, txService, organization, owners, runAs } = await setup();

      const first = txService.transaction(async () => {
        await runAs(owners[0].user, "owner", () => service.removeMember(owners[1].membership.id));
        await delay(200);
      });
      await delay(50);
      const second = runAs(owners[1].user, "owner", () => service.removeMember(owners[0].membership.id));

      await expect(first).resolves.toBeUndefined();
      await expect(second).rejects.toMatchObject({ status: 403, errorCode: OWNER_ROLE_RESTRICTED_ERROR_CODE });
      expect(await repository.find({ organizationId: organization.id })).toEqual([expect.objectContaining({ id: owners[0].membership.id, role: "owner" })]);
    });

    it("drops the removed member's project grants and leaves their deployments with the organization", async () => {
      const { service, repository, organization, project, owners, runAs } = await setup();
      const member = await seedUser();
      const membership = await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "member" });
      await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id });
      const deployment = await seedDeploymentSetting({ userId: member.id, organizationId: organization.id, projectId: project.id });

      await runAs(owners[0].user, "owner", () => service.removeMember(membership.id));

      const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
      const ProjectMembers = resolveTable("ProjectMembers");
      const DeploymentSettings = resolveTable("DeploymentSettings");
      expect(await repository.findById(membership.id)).toBeUndefined();
      expect(
        await db
          .select()
          .from(ProjectMembers)
          .where(and(eq(ProjectMembers.organizationId, organization.id), eq(ProjectMembers.userId, member.id)))
      ).toEqual([]);
      expect(await db.select().from(DeploymentSettings).where(eq(DeploymentSettings.id, deployment.id))).toEqual([
        expect.objectContaining({ userId: member.id, organizationId: organization.id, projectId: project.id })
      ]);
    });

    it("keeps a member who created a Git deployment in the organization, and removes them once it is deleted", async () => {
      const { service, repository, organization, project, owners, runAs } = await setup();
      const member = await seedUser();
      const membership = await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "member" });
      const app = await seedApp({ organizationId: organization.id, projectId: project.id, userId: member.id });
      await seedApp({ organizationId: organization.id, projectId: project.id, userId: owners[0].user.id });

      await expect(runAs(owners[0].user, "owner", () => service.removeMember(membership.id))).rejects.toMatchObject({
        status: 409,
        errorCode: "member_git_deployments",
        data: { gitDeploymentCount: 1 }
      });
      expect(await repository.findById(membership.id)).toMatchObject({ id: membership.id });

      const Apps = resolveTable("Apps");
      await container.resolve<ApiPgDatabase>(POSTGRES_DB).delete(Apps).where(eq(Apps.id, app.id));
      await runAs(owners[0].user, "owner", () => service.removeMember(membership.id));

      expect(await repository.findById(membership.id)).toBeUndefined();
    });

    it("queues stopping the team's alerts to the removed member, keyed on a digest of their address", async () => {
      const { service, organization, owners, runAs } = await setup();
      const member = await seedUser({ email: faker.internet.email() });
      const membership = await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "member" });
      const addressSha256 = createHash("sha256").update(member.email!.toLowerCase()).digest("hex");

      await runAs(owners[0].user, "owner", () => service.removeMember(membership.id));

      const jobs = await findJobRows(StopTeamAlertsToDepartedMember[JOB_NAME], { data: { userId: member.id } });
      expect(jobs.map(({ data }) => data)).toEqual([{ organizationId: organization.id, userId: member.id, addressSha256, version: 1 }]);
    });
  });

  describe("leave", () => {
    it("drops the leaving member's project grants, keeps their deployments with the team and queues stopping its alerts to them", async () => {
      const { service, repository, organization, project, runAs } = await setup();
      const member = await seedUser({ email: faker.internet.email() });
      const membership = await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "member" });
      await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id });
      const deployment = await seedDeploymentSetting({ userId: member.id, organizationId: organization.id, projectId: project.id });

      await runAs(member, "member", () => service.leave(organization.id));

      const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
      const ProjectMembers = resolveTable("ProjectMembers");
      const DeploymentSettings = resolveTable("DeploymentSettings");
      expect(await repository.findById(membership.id)).toBeUndefined();
      expect(await db.select().from(ProjectMembers).where(eq(ProjectMembers.userId, member.id))).toEqual([]);
      expect(await db.select().from(DeploymentSettings).where(eq(DeploymentSettings.id, deployment.id))).toEqual([
        expect.objectContaining({ userId: member.id, organizationId: organization.id, projectId: project.id })
      ]);
      const jobs = await findJobRows(StopTeamAlertsToDepartedMember[JOB_NAME], { data: { userId: member.id } });
      expect(jobs.map(({ data }) => data)).toEqual([expect.objectContaining({ organizationId: organization.id, userId: member.id })]);
    });

    it("keeps a member who created a Git deployment in the team from leaving it, while one they created elsewhere does not", async () => {
      const { service, repository, organization, project, runAs } = await setup();
      const elsewhere = await seedOrganizationWithOwner();
      const member = elsewhere.user;
      const membership = await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "member" });
      await seedApp({ organizationId: elsewhere.organization.id, projectId: elsewhere.project.id, userId: member.id });
      const app = await seedApp({ organizationId: organization.id, projectId: project.id, userId: member.id });

      await expect(runAs(member, "member", () => service.leave(organization.id))).rejects.toMatchObject({
        status: 409,
        errorCode: "member_git_deployments",
        data: { gitDeploymentCount: 1 }
      });
      expect(await repository.findById(membership.id)).toMatchObject({ id: membership.id });

      const Apps = resolveTable("Apps");
      await container.resolve<ApiPgDatabase>(POSTGRES_DB).delete(Apps).where(eq(Apps.id, app.id));
      await runAs(member, "member", () => service.leave(organization.id));

      expect(await repository.findById(membership.id)).toBeUndefined();
    });

    it("refuses a member who is handed ownership while leaving", async () => {
      const { service, repository, txService, organization, owners, runAs } = await setup();
      const member = await seedUser();
      const membership = await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "admin" });

      const transfer = txService.transaction(async () => {
        await runAs(owners[0].user, "owner", () => service.transferOwnership(membership.id, SESSION));
        await delay(200);
      });
      await delay(50);
      const leaving = runAs(member, "admin", () => service.leave(organization.id));

      await expect(transfer).resolves.toBeUndefined();
      await expect(leaving).rejects.toMatchObject({ status: 409, errorCode: OWNER_CANNOT_LEAVE_ERROR_CODE });
      expect(await repository.findById(membership.id)).toMatchObject({ role: "owner" });
    });
  });

  describe("transferOwnership", () => {
    it("hands ownership to the member and steps the caller down to admin", async () => {
      const { service, repository, organization, owners, runAs } = await setup();
      await repository.updateBy({ id: owners[1].membership.id }, { role: "member" });

      const transferred = await runAs(owners[0].user, "owner", () => service.transferOwnership(owners[1].membership.id, SESSION));

      expect(transferred).toMatchObject({ id: owners[1].membership.id, role: "owner", username: owners[1].user.username, email: owners[1].user.email });
      expect(await repository.findById(owners[0].membership.id)).toMatchObject({ role: "admin" });
      expect(await repository.count({ organizationId: organization.id, role: "owner" })).toBe(1);
    });
  });

  async function seedMemberOnSpecificProjects({ organizationId, projectId }: { organizationId: string; projectId: string }) {
    const member = await seedUser({ username: faker.internet.username() });
    const membership = await seedOrganizationMember({ organizationId, userId: member.id, role: "member", projectAccess: "selected" });
    const otherProject = await seedProject({ organizationId });
    await seedProjectMember({ organizationId, projectId, userId: member.id, role: "member" });

    return { member, membership, otherProject };
  }

  async function grantsOf(organizationId: string, userId: string) {
    const ProjectMembers = resolveTable("ProjectMembers");

    return await container
      .resolve<ApiPgDatabase>(POSTGRES_DB)
      .select({ projectId: ProjectMembers.projectId, role: ProjectMembers.role })
      .from(ProjectMembers)
      .where(and(eq(ProjectMembers.organizationId, organizationId), eq(ProjectMembers.userId, userId)));
  }

  async function activitiesOf(organizationId: string) {
    const OrganizationActivities = resolveTable("OrganizationActivities");

    return await container
      .resolve<ApiPgDatabase>(POSTGRES_DB)
      .select()
      .from(OrganizationActivities)
      .where(and(eq(OrganizationActivities.organizationId, organizationId), eq(OrganizationActivities.type, "member_updated")));
  }

  async function setup() {
    await jobWorkers();
    const service = container.resolve(OrganizationMemberService);
    const repository = container.resolve(OrganizationMemberRepository);
    const txService = container.resolve(TxService);
    const executionContextService = container.resolve(ExecutionContextService);
    const abilityService = container.resolve(AbilityService);
    const { organization, project, user: firstUser, membership: first } = await seedOrganizationWithOwner();
    const secondUser = await seedUser();
    const second = await seedOrganizationMember({ organizationId: organization.id, userId: secondUser.id, role: "owner" });

    function runAs<R>(user: UserOutput, role: OrganizationRole, act: () => Promise<R>) {
      return executionContextService.runWithContext(async () => {
        executionContextService.set("CURRENT_USER", user);
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId: organization.id, role }));
        executionContextService.set("ABILITY", abilityService.getAbilityFor("REGULAR_USER", user));

        return await act();
      });
    }

    return {
      service,
      repository,
      txService,
      organization,
      project,
      runAs,
      owners: [
        { user: firstUser, membership: first },
        { user: secondUser, membership: second }
      ]
    };
  }
});
