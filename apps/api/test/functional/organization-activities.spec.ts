import { faker } from "@faker-js/faker";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { container } from "tsyringe";

import { startJobQueues } from "@src/app/providers/jobs.provider";
import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import type { OrganizationRole } from "@src/organization/model-schemas/organization-member/organization-member.schema";
import { app } from "@src/rest-app";

import {
  seedOrganizationActivity,
  seedOrganizationMember,
  seedOrganizationWithOwner,
  seedProject,
  seedProjectMember
} from "@test/seeders/db/organization.seeder";
import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";

type ActivityPage = { data: { id: string }[]; nextCursor: string | null };

describe("Organization activities", () => {
  beforeAll(async () => {
    await startJobQueues();
  }, 20_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await container.dispose();
  });

  describe("GET /v1/organization-activities", () => {
    it("lists the activities of the active organization newest first, a page at a time", async () => {
      const { listActivities, team, owner } = await setupCaller({ role: "owner" });
      const project = await seedProject({ organizationId: team.id });
      const oldest = await seedOrganizationActivity({ organizationId: team.id, actorUserId: null, createdAt: new Date("2026-05-01T09:00:00.000Z") });
      const middle = await seedOrganizationActivity({
        organizationId: team.id,
        projectId: project.id,
        actorUserId: owner.id,
        type: "project_created",
        payload: { projectName: project.name },
        createdAt: new Date("2026-05-01T10:00:00.000Z")
      });
      const newest = await seedOrganizationActivity({ organizationId: team.id, createdAt: new Date("2026-05-01T11:00:00.000Z") });
      const { organization: other } = await seedOrganizationWithOwner();
      await seedOrganizationActivity({ organizationId: other.id });

      const firstResponse = await listActivities({ limit: "2" });
      const firstPage = (await firstResponse.json()) as ActivityPage;
      const secondResponse = await listActivities({ limit: "2", cursor: firstPage.nextCursor! });

      expect(firstResponse.status).toBe(200);
      expect(firstPage).toEqual({
        data: [
          expect.objectContaining({ id: newest.id }),
          {
            id: middle.id,
            projectId: project.id,
            actor: { id: owner.id, username: owner.username },
            type: "project_created",
            payload: { projectName: project.name },
            createdAt: "2026-05-01T10:00:00.000Z"
          }
        ],
        nextCursor: expect.any(String)
      });
      expect(await secondResponse.json()).toEqual({
        data: [{ id: oldest.id, projectId: null, actor: null, type: oldest.type, payload: oldest.payload, createdAt: "2026-05-01T09:00:00.000Z" }],
        nextCursor: null
      });
    });

    it("keeps to the project it is asked about", async () => {
      const { listActivities, team } = await setupCaller({ role: "admin" });
      const project = await seedProject({ organizationId: team.id });
      const inProject = await seedOrganizationActivity({ organizationId: team.id, projectId: project.id });
      await seedOrganizationActivity({ organizationId: team.id });

      const response = await listActivities({ projectId: project.id });

      expect(idsOf(await response.json())).toEqual([inProject.id]);
    });

    it("keeps to the deployment and type it is asked about", async () => {
      const { listActivities, team, owner } = await setupCaller({ role: "admin" });
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const created = await seedOrganizationActivity({
        organizationId: team.id,
        actorUserId: owner.id,
        type: "deployment_created",
        payload: { dseq, name: "web" }
      });
      const updated = await seedOrganizationActivity({ organizationId: team.id, type: "deployment_updated", payload: { dseq, name: "web" } });
      await seedOrganizationActivity({ organizationId: team.id, type: "deployment_created", payload: { dseq: `${dseq}0`, name: "api" } });

      const [ofDeployment, ofPaddedDseq, creation] = await Promise.all([
        listActivities({ dseq }),
        listActivities({ dseq: `00${dseq}` }),
        listActivities({ dseq, type: "deployment_created" })
      ]);

      expect(idsOf(await ofDeployment.json()).sort()).toEqual([created.id, updated.id].sort());
      expect(idsOf(await ofPaddedDseq.json()).sort()).toEqual([created.id, updated.id].sort());
      expect(((await creation.json()) as ActivityPage).data).toEqual([
        expect.objectContaining({ id: created.id, actor: { id: owner.id, username: owner.username } })
      ]);
    });

    it.each<Record<string, string>>([{ dseq: "web" }, { dseq: "0" }, { type: "lease_created" }])(
      "refuses a filter that names no deployment or activity type: %o",
      async query => {
        const { listActivities } = await setupCaller({ role: "owner" });

        const response = await listActivities(query);

        expect(response.status).toBe(400);
      }
    );

    it.each(["member", "viewer"] as const)("shows a %s the activities of its granted projects and of the whole organization only", async role => {
      const { listActivities, team, user } = await setupCaller({ role });
      const granted = await seedProject({ organizationId: team.id });
      const notGranted = await seedProject({ organizationId: team.id });
      await seedProjectMember({ organizationId: team.id, projectId: granted.id, userId: user.id, role: "viewer" });
      const organizationWide = await seedOrganizationActivity({ organizationId: team.id, createdAt: new Date("2026-05-01T09:00:00.000Z") });
      const inGranted = await seedOrganizationActivity({ organizationId: team.id, projectId: granted.id, createdAt: new Date("2026-05-01T10:00:00.000Z") });
      await seedOrganizationActivity({ organizationId: team.id, projectId: notGranted.id });

      const response = await listActivities({});

      expect(idsOf(await response.json())).toEqual([inGranted.id, organizationWide.id]);
    });

    it("shows billing only the activities about the whole organization", async () => {
      const { listActivities, team } = await setupCaller({ role: "billing" });
      const project = await seedProject({ organizationId: team.id });
      const organizationWide = await seedOrganizationActivity({ organizationId: team.id });
      await seedOrganizationActivity({ organizationId: team.id, projectId: project.id, type: "deployment_created", payload: { dseq: "1", name: "web" } });

      const response = await listActivities({});

      expect(idsOf(await response.json())).toEqual([organizationWide.id]);
    });

    it.each(["owner", "admin"] as const)("shows a %s the address an invitation went to", async role => {
      const { listActivities, team, owner } = await setupCaller({ role });
      const invited = await seedOrganizationActivity({
        organizationId: team.id,
        actorUserId: owner.id,
        type: "member_invited",
        payload: { email: "lena@acme.com", role: "member" }
      });

      const response = await listActivities({});

      expect(((await response.json()) as ActivityPage).data).toEqual([
        expect.objectContaining({ id: invited.id, payload: { email: "lena@acme.com", role: "member" } })
      ]);
    });

    it.each(["member", "viewer", "billing"] as const)("keeps the address an invitation went to from a %s", async role => {
      const { listActivities, team, owner } = await setupCaller({ role });
      const invited = await seedOrganizationActivity({
        organizationId: team.id,
        actorUserId: owner.id,
        type: "member_invited",
        payload: { email: "lena@acme.com", role: "member" }
      });

      const response = await listActivities({});

      expect(((await response.json()) as ActivityPage).data).toEqual([
        expect.objectContaining({ id: invited.id, actor: { id: owner.id, username: owner.username }, payload: { role: "member" } })
      ]);
    });

    it("refuses a cursor it did not hand out", async () => {
      const { listActivities } = await setupCaller({ role: "owner" });

      const response = await listActivities({ cursor: "not-a-cursor" });

      expect(response.status).toBe(400);
    });

    it("refuses a page larger than 100 activities", async () => {
      const { listActivities } = await setupCaller({ role: "owner" });

      const response = await listActivities({ limit: "101" });

      expect(response.status).toBe(400);
    });
  });

  describe("a team forming", () => {
    it("shows the team's creation, an invitation and the invitee joining, each by who did it", async () => {
      const { user: owner } = await seedOrganizationWithOwner({ type: "personal", user: createSignedUpUserInput() });
      const admin = await seedUser(createSignedUpUserInput());
      const { user: invitee } = await seedOrganizationWithOwner({
        type: "personal",
        user: { ...createSignedUpUserInput(), email: faker.internet.email().toLowerCase(), emailVerified: true }
      });
      const [ownerBearer, adminBearer, inviteeBearer] = signInAll([owner.userId!, admin.userId!, invitee.userId!]);
      const name = `Acme ${faker.string.alphanumeric(10)}`;

      const created = await post("/v1/organizations", { authorization: ownerBearer }, { name });
      const { data: team } = (await created.json()) as { data: { id: string } };
      await seedOrganizationMember({ organizationId: team.id, userId: admin.id, role: "admin" });
      const asAdmin = { authorization: adminBearer, "x-organization-id": team.id };
      const invited = await post("/v1/organization-invitations", asAdmin, { emails: [invitee.email!], role: "member", projectAccess: "all" });
      const [invitation] = ((await invited.json()) as { data: { id: string }[] }).data;
      const linked = await app.request(`/v1/organization-invitations/${invitation.id}/link`, { method: "POST", headers: asAdmin });
      const { url } = ((await linked.json()) as { data: { url: string } }).data;
      const accepted = await post("/v1/invitations/accept", { authorization: inviteeBearer }, { token: url.split("#token=")[1] });
      const response = await app.request("/v1/organization-activities", { headers: { authorization: ownerBearer, "x-organization-id": team.id } });

      expect([created.status, invited.status, linked.status, accepted.status]).toEqual([201, 201, 200, 200]);
      expect(((await response.json()) as ActivityPage).data).toEqual([
        expect.objectContaining({ projectId: null, actor: { id: invitee.id, username: invitee.username }, type: "member_joined", payload: { role: "member" } }),
        expect.objectContaining({
          projectId: null,
          actor: { id: admin.id, username: admin.username },
          type: "member_invited",
          payload: { email: invitee.email, role: "member" }
        }),
        expect.objectContaining({
          projectId: null,
          actor: { id: owner.id, username: owner.username },
          type: "organization_created",
          payload: { organizationName: name }
        })
      ]);
    });
  });

  function idsOf(body: unknown) {
    return (body as ActivityPage).data.map(({ id }) => id);
  }

  async function post(path: string, headers: Record<string, string>, data: unknown) {
    return await app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ data }) });
  }

  function signIn(externalUserId: string) {
    return signInAll([externalUserId])[0];
  }

  function signInAll(externalUserIds: string[]) {
    const externalUserIdByToken = new Map(externalUserIds.map(externalUserId => [faker.string.alphanumeric(40), externalUserId]));
    vi.spyOn(container.resolve(UserAuthTokenService), "getValidUserId").mockImplementation(
      async header => externalUserIdByToken.get(header.replace(/^Bearer +/i, "")) ?? null
    );

    return [...externalUserIdByToken.keys()].map(token => `Bearer ${token}`);
  }

  function createSignedUpUserInput() {
    return { userId: `auth0|${faker.string.alphanumeric(24)}`, username: `user-${faker.string.alphanumeric(12)}` };
  }

  async function setupCaller(input: { role: OrganizationRole }) {
    const { user: owner, organization: team } = await seedOrganizationWithOwner({ user: createSignedUpUserInput() });
    const caller = input.role === "owner" ? owner : await seedUser(createSignedUpUserInput());
    if (input.role !== "owner") {
      await seedOrganizationMember({ organizationId: team.id, userId: caller.id, role: input.role });
    }
    const authorization = signIn(caller.userId!);

    const listActivities = (query: Record<string, string>) =>
      app.request(`/v1/organization-activities?${new URLSearchParams(query)}`, { headers: { authorization, "x-organization-id": team.id } });

    return { listActivities, team, owner, user: caller };
  }
});
