import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { eq } from "drizzle-orm";
import { setTimeout as delay } from "node:timers/promises";
import { container } from "tsyringe";

import { AbilityService } from "@src/auth/services/ability/ability.service";
import { ManagedUserWalletService } from "@src/billing/services/managed-user-wallet/managed-user-wallet.service";
import { WalletInitializerService } from "@src/billing/services/wallet-initializer/wallet-initializer.service";
import { type ApiPgDatabase, POSTGRES_DB, resolveTable } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { MAX_NUMBERED_SLUG_SUFFIX, toSlug } from "@src/organization/lib/slug/slug";
import { ORGANIZATION_CONFIG } from "@src/organization/providers/config.provider";
import { type OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { OrganizationActivityService } from "@src/organization/services/organization-activity/organization-activity.service";
import type { OrganizationContext } from "@src/organization/types/organization-context";
import type { UserOutput } from "@src/user/repositories";
import { ORGANIZATION_LIMIT_REACHED_ERROR_CODE, ORGANIZATION_NAME_TAKEN_ERROR_CODE, TeamOrganizationService } from "./team-organization.service";

import { seedOrganization, seedOrganizationMember, seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

describe(TeamOrganizationService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("create", () => {
    it("commits the team organization, its owner, its default project and a wallet without a trial together", async () => {
      const { service, user, runAs, readTeam } = await setup();
      const name = uniqueName();

      const { organization } = await runAs(user, () => service.create(name));

      expect(await readTeam(organization.id)).toEqual({
        organization: expect.objectContaining({ name, slug: toSlug(name), type: "team", createdByUserId: user.id, deletedAt: null }),
        members: [expect.objectContaining({ userId: user.id, role: "owner" })],
        projects: [expect.objectContaining({ name: "default-project", slug: "default-project", isDefault: true, createdByUserId: user.id })],
        wallets: [
          expect.objectContaining({
            userId: null,
            createdByUserId: user.id,
            isTrialing: false,
            activatedAt: null,
            address: expect.stringMatching(/^akash1/)
          })
        ]
      });
    });

    it("records the creation in the new team's activity only, by the caller and under the team's name", async () => {
      const { service, user, personal, runAs, activitiesOf } = await setup();
      const name = uniqueName();

      const { organization } = await runAs(user, () => service.create(name));

      expect(await activitiesOf({ organizationId: organization.id })).toEqual([
        expect.objectContaining({ type: "organization_created", actorUserId: user.id, projectId: null, payload: { organizationName: name } })
      ]);
      expect(await activitiesOf({ organizationId: personal.id })).toEqual([]);
    });

    it("records nothing for a creation refused once the caller reached the limit", async () => {
      const { service, user, runAs, teamLimit, activitiesOf } = await setup();
      await seedTeamsCreatedBy(user, teamLimit);

      await expect(runAs(user, () => service.create(uniqueName()))).rejects.toMatchObject({ status: 403, errorCode: ORGANIZATION_LIMIT_REACHED_ERROR_CODE });

      expect(await activitiesOf({ actorUserId: user.id })).toEqual([]);
    });

    it("leaves neither the team nor its activity behind when the creation fails after recording it", async () => {
      const { service, user, runAs, activitiesOf, countTeamsCreatedBy } = await setup();
      const organizationActivityService = container.resolve(OrganizationActivityService);
      const recordTeamCreated = organizationActivityService.recordTeamCreated.bind(organizationActivityService);
      vi.spyOn(organizationActivityService, "recordTeamCreated").mockImplementation(async activity => {
        await recordTeamCreated(activity);
        throw new Error("failed after recording");
      });

      await expect(runAs(user, () => service.create(uniqueName()))).rejects.toThrow("failed after recording");

      expect(await countTeamsCreatedBy(user)).toBe(0);
      expect(await activitiesOf({ actorUserId: user.id })).toEqual([]);
    });

    it("leaves nothing behind when the wallet cannot be provisioned", async () => {
      const { service, user, runAs, db, activitiesOf } = await setup();
      vi.spyOn(container.resolve(ManagedUserWalletService), "createWallet").mockRejectedValue(new Error("derivation failed"));

      await expect(runAs(user, () => service.create("Acme Corp"))).rejects.toThrow("derivation failed");

      const organizations = await db
        .select()
        .from(resolveTable("Organizations"))
        .where(eq(resolveTable("Organizations").createdByUserId, user.id));
      const wallets = await db
        .select()
        .from(resolveTable("UserWallets"))
        .where(eq(resolveTable("UserWallets").createdByUserId, user.id));
      expect(organizations.map(organization => organization.type)).toEqual(["personal"]);
      expect(wallets).toEqual([]);
      expect(await activitiesOf({ actorUserId: user.id })).toEqual([]);
    });

    it("takes the next numbered slug when another organization holds the name's slug", async () => {
      const { service, user, runAs } = await setup();
      const name = uniqueName();
      await seedOrganization({ slug: toSlug(name), deletedAt: new Date() });

      const { organization } = await runAs(user, () => service.create(name));

      expect(organization.slug).toBe(`${toSlug(name)}-2`);
    });

    it("takes a random slug suffix once every numbered slug of the name is held", async () => {
      const { service, user, runAs } = await setup();
      const name = uniqueName();
      const slug = toSlug(name);
      await seedOrganization({ slug, deletedAt: new Date() });
      for (let suffix = 2; suffix <= MAX_NUMBERED_SLUG_SUFFIX; suffix++) {
        await seedOrganization({ slug: `${slug}-${suffix}`, deletedAt: new Date() });
      }

      const { organization } = await runAs(user, () => service.create(name));

      expect(organization.slug).toMatch(new RegExp(`^${slug}-[0-9a-f]{8}$`));
    });

    it("lets only one of several concurrent creations past the limit", async () => {
      const { service, user, runAs, slowDownWalletProvisioning, countTeamsCreatedBy, teamLimit } = await setup();
      await seedTeamsCreatedBy(user, teamLimit - 1);
      slowDownWalletProvisioning();

      const outcomes = await Promise.allSettled([1, 2, 3].map(index => runAs(user, () => service.create(`Team ${index}`))));

      expect(outcomes.map(outcome => outcome.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]);
      expect(outcomes.filter(outcome => outcome.status === "rejected")).toEqual([
        expect.objectContaining({ reason: expect.objectContaining({ status: 403, errorCode: ORGANIZATION_LIMIT_REACHED_ERROR_CODE }) }),
        expect.objectContaining({ reason: expect.objectContaining({ status: 403, errorCode: ORGANIZATION_LIMIT_REACHED_ERROR_CODE }) })
      ]);
      expect(await countTeamsCreatedBy(user)).toBe(teamLimit);
    });

    it("counts only the live organizations the caller created toward the limit", async () => {
      const { service, user, runAs, teamLimit } = await setup();
      await seedTeamsCreatedBy(user, teamLimit, { deletedAt: new Date() });
      await seedTeamsCreatedBy(user, teamLimit - 1);

      await expect(runAs(user, () => service.create(uniqueName()))).resolves.toMatchObject({ role: "owner" });
      await expect(runAs(user, () => service.create(uniqueName()))).rejects.toMatchObject({
        status: 403,
        errorCode: ORGANIZATION_LIMIT_REACHED_ERROR_CODE,
        data: { limit: teamLimit }
      });
    });

    it("does not count organizations the caller only joined toward the limit", async () => {
      const { service, user, runAs, teamLimit } = await setup();
      const { user: creator } = await seedOrganizationWithOwner({ type: "personal" });
      for (let index = 0; index < teamLimit; index++) {
        const team = await seedOrganization({ createdByUserId: creator.id, type: "team" });
        await seedOrganizationMember({ organizationId: team.id, userId: user.id, role: "admin" });
      }

      await expect(runAs(user, () => service.create(uniqueName()))).resolves.toMatchObject({ role: "owner" });
    });

    it("lets only one of several concurrent creations with the same name through, whatever its case", async () => {
      const { service, user, runAs, slowDownWalletProvisioning, countTeamsCreatedBy } = await setup();
      slowDownWalletProvisioning();

      const outcomes = await Promise.allSettled(["Acme Corp", "ACME CORP", "acme corp"].map(name => runAs(user, () => service.create(name))));

      expect(outcomes.map(outcome => outcome.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]);
      expect(outcomes.filter(outcome => outcome.status === "rejected")).toEqual([
        expect.objectContaining({ reason: expect.objectContaining({ status: 409, errorCode: ORGANIZATION_NAME_TAKEN_ERROR_CODE }) }),
        expect.objectContaining({ reason: expect.objectContaining({ status: 409, errorCode: ORGANIZATION_NAME_TAKEN_ERROR_CODE }) })
      ]);
      expect(await countTeamsCreatedBy(user)).toBe(1);
    });

    it("reuses the name of a deleted organization or of one the caller left", async () => {
      const { service, user, runAs } = await setup();
      const { organization: deleted } = await seedOrganizationWithOwner({ name: "Acme Corp", deletedAt: new Date() });
      await seedOrganizationMember({ organizationId: deleted.id, userId: user.id });
      await seedOrganizationWithOwner({ name: "Acme Corp" });

      await expect(runAs(user, () => service.create("acme corp"))).resolves.toMatchObject({ organization: expect.objectContaining({ name: "acme corp" }) });
    });
  });

  describe("rename", () => {
    it("waits for a transaction that locks the organization and then the caller, instead of deadlocking with it", async () => {
      const { service, user, runAs } = await setup();
      const { organization: team } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: team.id, userId: user.id, role: "owner" });
      const organizationRepository = container.resolve(OrganizationRepository);
      const txService = container.resolve(TxService);

      const settlement = txService.transaction(async () => {
        await organizationRepository.findOneByAndLock({ id: team.id }, { strength: "no key update" });
        await delay(150);
        await organizationRepository.lockUserForOrganizationChanges(user.id);
      });
      await delay(50);
      const rename = runAs(user, () => service.rename(team.id, "Acme Labs"), createOrganizationContext({ organizationId: team.id, organizationType: "team" }));

      await expect(Promise.all([settlement, rename])).resolves.toEqual([
        undefined,
        expect.objectContaining({ organization: expect.objectContaining({ name: "Acme Labs" }) })
      ]);
    });

    it("lets only one of a rename and a creation to the same name through", async () => {
      const { service, user, runAs, slowDownWalletProvisioning } = await setup();
      const { organization: team } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: team.id, userId: user.id, role: "admin" });
      slowDownWalletProvisioning();

      const outcomes = await Promise.allSettled([
        runAs(user, () => service.create("Shared Name")),
        runAs(
          user,
          () => service.rename(team.id, "SHARED NAME"),
          createOrganizationContext({ organizationId: team.id, organizationType: "team", role: "admin" })
        )
      ]);

      expect(outcomes.map(outcome => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(outcomes.find(outcome => outcome.status === "rejected")).toMatchObject({
        reason: expect.objectContaining({ status: 409, errorCode: ORGANIZATION_NAME_TAKEN_ERROR_CODE })
      });
    });

    it("keeps the slug of a renamed organization", async () => {
      const { service, user, runAs, db } = await setup();
      const { organization: team } = await seedOrganizationWithOwner();
      await seedOrganizationMember({ organizationId: team.id, userId: user.id, role: "owner" });

      await runAs(user, () => service.rename(team.id, "Acme Labs"), createOrganizationContext({ organizationId: team.id, organizationType: "team" }));

      const [renamed] = await db
        .select()
        .from(resolveTable("Organizations"))
        .where(eq(resolveTable("Organizations").id, team.id));
      expect(renamed).toMatchObject({ name: "Acme Labs", slug: team.slug });
    });

    it("records the rename in the team's activity, by the caller, with the names before and after", async () => {
      const { service, user, runAs, activitiesOf } = await setup();
      const { organization: team } = await seedOrganizationWithOwner({ name: "Acme Corp" });
      await seedOrganizationMember({ organizationId: team.id, userId: user.id, role: "admin" });

      await runAs(
        user,
        () => service.rename(team.id, "Acme Labs"),
        createOrganizationContext({ organizationId: team.id, organizationType: "team", role: "admin" })
      );

      expect(await activitiesOf({ organizationId: team.id })).toEqual([
        expect.objectContaining({
          type: "organization_renamed",
          actorUserId: user.id,
          projectId: null,
          payload: { fromName: "Acme Corp", toName: "Acme Labs" }
        })
      ]);
    });

    it("keeps the old name and records nothing when the rename fails after recording it", async () => {
      const { service, user, runAs, activitiesOf, readTeam } = await setup();
      const { organization: team } = await seedOrganizationWithOwner({ name: "Acme Corp" });
      await seedOrganizationMember({ organizationId: team.id, userId: user.id, role: "owner" });
      const organizationActivityService = container.resolve(OrganizationActivityService);
      const record = organizationActivityService.record.bind(organizationActivityService);
      vi.spyOn(organizationActivityService, "record").mockImplementation(async activity => {
        await record(activity);
        throw new Error("failed after recording");
      });

      await expect(
        runAs(user, () => service.rename(team.id, "Acme Labs"), createOrganizationContext({ organizationId: team.id, organizationType: "team" }))
      ).rejects.toThrow("failed after recording");

      expect((await readTeam(team.id)).organization).toMatchObject({ name: "Acme Corp" });
      expect(await activitiesOf({ organizationId: team.id })).toEqual([]);
    });

    it("records each of two concurrent renames from the name the other left, so the renames chain to the stored name", async () => {
      const { service, user, runAs, activitiesOf, readTeam } = await setup();
      const { organization: team } = await seedOrganizationWithOwner({ name: "Acme Corp" });
      await seedOrganizationMember({ organizationId: team.id, userId: user.id, role: "owner" });
      const context = createOrganizationContext({ organizationId: team.id, organizationType: "team" });

      await Promise.all([runAs(user, () => service.rename(team.id, "Acme Labs"), context), runAs(user, () => service.rename(team.id, "Acme Works"), context)]);

      const renames = (await activitiesOf({ organizationId: team.id })).map(activity => activity.payload);
      const first = renames.find(payload => payload.fromName === "Acme Corp");
      const second = renames.find(payload => payload !== first);
      expect(renames).toHaveLength(2);
      expect([first?.toName, second?.toName].sort()).toEqual(["Acme Labs", "Acme Works"]);
      expect(second?.fromName).toBe(first?.toName);
      expect((await readTeam(team.id)).organization.name).toBe(second?.toName);
    });
  });

  function uniqueName() {
    return `Acme ${faker.string.alphanumeric(10)}`;
  }

  async function seedTeamsCreatedBy(user: UserOutput, count: number, overrides: Partial<OrganizationOutput> = {}) {
    for (let index = 0; index < count; index++) {
      await seedOrganization({ createdByUserId: user.id, type: "team", ...overrides });
    }
  }

  async function setup() {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const service = container.resolve(TeamOrganizationService);
    const executionContextService = container.resolve(ExecutionContextService);
    const abilityService = container.resolve(AbilityService);
    const walletInitializerService = container.resolve(WalletInitializerService);
    const teamLimit = container.resolve(ORGANIZATION_CONFIG).TEAM_ORGANIZATIONS_PER_USER_LIMIT;
    const { user, organization: personal } = await seedOrganizationWithOwner({ type: "personal" });

    function runAs<R>(caller: UserOutput, act: () => Promise<R>, context?: OrganizationContext) {
      return executionContextService.runWithContext(async () => {
        executionContextService.set("CURRENT_USER", caller);
        executionContextService.set(
          "ORGANIZATION_CONTEXT",
          context ?? createOrganizationContext({ organizationId: personal.id, organizationType: "personal" })
        );
        executionContextService.set("ABILITY", abilityService.getAbilityFor("REGULAR_USER", caller));

        return await act();
      });
    }

    function slowDownWalletProvisioning() {
      const ensureTeamWallet = walletInitializerService.ensureTeamWallet.bind(walletInitializerService);
      vi.spyOn(walletInitializerService, "ensureTeamWallet").mockImplementation(async (...args) => {
        await delay(100);
        return await ensureTeamWallet(...args);
      });
    }

    async function countTeamsCreatedBy(caller: UserOutput) {
      const organizations = await db
        .select()
        .from(resolveTable("Organizations"))
        .where(eq(resolveTable("Organizations").createdByUserId, caller.id));

      return organizations.filter(organization => organization.type === "team").length;
    }

    async function readTeam(organizationId: string) {
      const [organization] = await db
        .select()
        .from(resolveTable("Organizations"))
        .where(eq(resolveTable("Organizations").id, organizationId));
      const members = await db
        .select()
        .from(resolveTable("OrganizationMembers"))
        .where(eq(resolveTable("OrganizationMembers").organizationId, organizationId));
      const projects = await db
        .select()
        .from(resolveTable("Projects"))
        .where(eq(resolveTable("Projects").organizationId, organizationId));
      const wallets = await db
        .select()
        .from(resolveTable("UserWallets"))
        .where(eq(resolveTable("UserWallets").organizationId, organizationId));

      return { organization, members, projects, wallets };
    }

    async function activitiesOf(filter: { organizationId: string } | { actorUserId: string }) {
      const activities = resolveTable("OrganizationActivities");
      const where = "organizationId" in filter ? eq(activities.organizationId, filter.organizationId) : eq(activities.actorUserId, filter.actorUserId);

      return await db.select().from(activities).where(where);
    }

    return { db, service, user, personal, teamLimit, runAs, slowDownWalletProvisioning, countTeamsCreatedBy, readTeam, activitiesOf };
  }
});
