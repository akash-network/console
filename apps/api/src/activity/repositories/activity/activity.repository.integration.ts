import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { deploymentCloseDedupeKeyOf } from "@src/activity/lib/dedupe-key/dedupe-key";
import type { ActivityInitiator, ActivityMeta, ActivityStatus, ActivityType, AlertActivityType } from "@src/activity/model-schemas";
import { AbilityService } from "@src/auth/services/ability/ability.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { UserRepository } from "@src/user/repositories/user/user.repository";
import { type ActivityFeed, ActivityRepository, isDedupeKeyTaken, isUnknownUser, type PendingActivitySummary } from "./activity.repository";

import { seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedApp, seedAppBuild } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganization, seedOrganizationWithOwner, seedProject } from "@test/seeders/db/organization.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

describe(ActivityRepository.name, () => {
  const OWNER = "akash1personal";

  describe("findPage", () => {
    it("lists the owner's activities newest first and leaves out everyone else's", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const stranger = await createUser();
      const older = await seed(owner.id, { createdAt: new Date("2026-10-05T10:00:00.000Z") });
      const newer = await seed(owner.id, { createdAt: new Date("2026-10-05T11:00:00.000Z") });
      await seed(stranger.id);

      const page = await repository.accessibleBy(owner.ability, "read").findPage({ limit: 10 });

      expect(page.map(activity => activity.id)).toEqual([newer.id, older.id]);
    });

    it("pages through activities sharing a millisecond without skipping or repeating any", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const createdAt = new Date("2026-10-05T10:00:00.123Z");
      const seeded = await Promise.all(Array.from({ length: 5 }, () => seed(owner.id, { createdAt })));
      const scoped = repository.accessibleBy(owner.ability, "read");

      const first = await scoped.findPage({ limit: 2 });
      const second = await scoped.findPage({ limit: 2, after: first[1] });
      const third = await scoped.findPage({ limit: 2, after: second[1] });

      const pagedIds = [...first, ...second, ...third].map(activity => activity.id);
      expect(pagedIds).toEqual(
        seeded
          .map(activity => activity.id)
          .sort()
          .reverse()
      );
    });

    it("keeps only the activities in the requested status", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const failed = await seed(owner.id, { status: "failed" });
      await seed(owner.id, { status: "succeeded" });

      const page = await repository.accessibleBy(owner.ability, "read").findPage({ limit: 10, status: "failed", type: "deployment_close" });

      expect(page.map(activity => activity.id)).toEqual([failed.id]);
    });

    it("lists only the activities filed in a team in that team's feed", async () => {
      const { repository, createUser, seedFeeds } = setup();
      const owner = await createUser();
      const { team, inTeam } = await seedFeeds(owner.id);

      const page = await repository.accessibleBy(owner.ability, "read").findPage({ limit: 10, feed: { organizationId: team.id, organizationType: "team" } });

      expect(page.map(activity => activity.id)).toEqual([inTeam.id]);
    });

    it("lists the personal organization's activities and those recorded before activities named one in the personal feed", async () => {
      const { repository, createUser, seedFeeds } = setup();
      const owner = await createUser();
      const { personal, inPersonal, unfiled } = await seedFeeds(owner.id);

      const page = await repository
        .accessibleBy(owner.ability, "read")
        .findPage({ limit: 10, feed: { organizationId: personal.id, organizationType: "personal" } });

      expect(page.map(activity => activity.id)).toEqual([unfiled.id, inPersonal.id]);
    });

    it("lists only what concerns the deployments of the given projects in a feed narrowed to them", async () => {
      const { repository, createUser, seedProjectFeed } = setup();
      const owner = await createUser();
      const { feed, aboutProject } = await seedProjectFeed(owner.id);

      const page = await repository.accessibleBy(owner.ability, "read").findPage({ limit: 10, feed });

      expect(page.map(activity => activity.id)).toEqual([aboutProject.id]);
    });

    it("lists in a personal feed narrowed to a project only what was filed in the personal organization about that project's deployments", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const personal = await seedOrganization({ type: "personal", createdByUserId: owner.id });
      const project = await seedProject({ organizationId: personal.id });
      const deployment = await seedDeploymentSetting({ userId: owner.id, organizationId: personal.id, projectId: project.id });
      const filed = await seed(owner.id, { organizationId: personal.id, meta: { dseq: deployment.dseq } });
      await seed(owner.id, { meta: { dseq: deployment.dseq } });

      const page = await repository
        .accessibleBy(owner.ability, "read")
        .findPage({ limit: 10, feed: { organizationId: personal.id, organizationType: "personal", projectIds: [project.id] } });

      expect(page.map(activity => activity.id)).toEqual([filed.id]);
    });

    it("leaves out an activity of another organization whose deployment shares its dseq with one of the given projects", async () => {
      const { repository, createUser, seedProjectFeed, seed } = setup();
      const owner = await createUser();
      const { feed, aboutProject } = await seedProjectFeed(owner.id);
      const otherTeam = await seedOrganization({ type: "team" });
      await seed(owner.id, { organizationId: otherTeam.id, meta: aboutProject.meta });

      const page = await repository
        .accessibleBy(owner.ability, "read")
        .findPage({ limit: 10, feed: { organizationId: otherTeam.id, organizationType: "team", projectIds: feed.projectIds } });

      expect(page).toEqual([]);
    });

    it("leaves out what concerns the lease a git build ran in, and keeps another owner's deployment sharing its dseq", async () => {
      const { repository, createUser, seed, seedBuildLease } = setup();
      const owner = await createUser();
      const stranger = await createUser();
      const { dseq } = await seedBuildLease(owner.id);
      const aboutApp = await seed(owner.id, { type: "deployment_update" });
      await seed(owner.id, { type: "deployment_create", meta: { dseq } });
      await seed(owner.id, { type: "lease_create", meta: { dseq } });
      const strangersDeployment = await seed(stranger.id, { meta: { dseq } });

      expect((await repository.accessibleBy(owner.ability, "read").findPage({ limit: 10 })).map(activity => activity.id)).toEqual([aboutApp.id]);
      expect((await repository.accessibleBy(stranger.ability, "read").findPage({ limit: 10 })).map(activity => activity.id)).toEqual([strangersDeployment.id]);
    });

    it("lists nothing in a feed narrowed to no project", async () => {
      const { repository, createUser, seedProjectFeed } = setup();
      const owner = await createUser();
      const { feed } = await seedProjectFeed(owner.id);

      const page = await repository.accessibleBy(owner.ability, "read").findPage({ limit: 10, feed: { ...feed, projectIds: [] } });

      expect(page).toEqual([]);
    });
  });

  describe("findByIdListedIn", () => {
    it("finds any of the owner's activities without a feed, and none of anyone else's", async () => {
      const { repository, createUser, seedFeeds, seed } = setup();
      const owner = await createUser();
      const stranger = await createUser();
      const { inTeam } = await seedFeeds(owner.id);
      const strangers = await seed(stranger.id);
      const scoped = repository.accessibleBy(owner.ability, "read");

      expect(await scoped.findByIdListedIn(inTeam.id)).toMatchObject({ id: inTeam.id, organizationId: inTeam.organizationId });
      expect(await scoped.findByIdListedIn(strangers.id)).toBeUndefined();
    });

    it("finds only an activity the feed it is given lists", async () => {
      const { repository, createUser, seedFeeds, seedProjectFeed } = setup();
      const owner = await createUser();
      const { personal, inTeam } = await seedFeeds(owner.id);
      const { feed, aboutProject, aboutOtherProject } = await seedProjectFeed(owner.id);
      const scoped = repository.accessibleBy(owner.ability, "read");

      expect(await scoped.findByIdListedIn(aboutProject.id, feed)).toMatchObject({ id: aboutProject.id });
      expect(await scoped.findByIdListedIn(aboutOtherProject.id, feed)).toBeUndefined();
      expect(await scoped.findByIdListedIn(inTeam.id, { organizationId: personal.id, organizationType: "personal" })).toBeUndefined();
    });
  });

  describe("countUnseen", () => {
    it("counts only the owner's activities nobody has marked seen", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const stranger = await createUser();
      await seed(owner.id);
      await seed(owner.id);
      await seed(owner.id, { seenAt: new Date() });
      await seed(stranger.id);

      expect(await repository.accessibleBy(owner.ability, "read").countUnseen()).toBe(2);
    });

    it("leaves out what concerns the lease a git build ran in", async () => {
      const { repository, createUser, seed, seedBuildLease } = setup();
      const owner = await createUser();
      const { dseq } = await seedBuildLease(owner.id);
      await seed(owner.id);
      await seed(owner.id, { meta: { dseq } });

      expect(await repository.accessibleBy(owner.ability, "read").countUnseen()).toBe(1);
    });

    it("counts only the unseen activities of the feed it is given", async () => {
      const { repository, createUser, seedFeeds } = setup();
      const owner = await createUser();
      const { team, personal } = await seedFeeds(owner.id);
      const scoped = repository.accessibleBy(owner.ability, "read");

      expect(await scoped.countUnseen({ organizationId: team.id, organizationType: "team" })).toBe(1);
      expect(await scoped.countUnseen({ organizationId: personal.id, organizationType: "personal" })).toBe(2);
    });
  });

  describe("markSeen", () => {
    it("marks the selected activities of the owner and ignores ids belonging to someone else", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const stranger = await createUser();
      const selected = await seed(owner.id);
      const unselected = await seed(owner.id);
      const strangers = await seed(stranger.id);

      await repository.accessibleBy(owner.ability, "update").markSeen({ ids: [selected.id, strangers.id] });

      expect((await repository.findById(selected.id))?.seenAt).not.toBeNull();
      expect((await repository.findById(unselected.id))?.seenAt).toBeNull();
      expect((await repository.findById(strangers.id))?.seenAt).toBeNull();
    });

    it("marks every activity created up to the given time", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const before = await seed(owner.id, { createdAt: new Date("2026-10-05T10:00:00.000Z") });
      const at = await seed(owner.id, { createdAt: new Date("2026-10-05T11:00:00.000Z") });
      const after = await seed(owner.id, { createdAt: new Date("2026-10-05T12:00:00.000Z") });

      await repository.accessibleBy(owner.ability, "update").markSeen({ upTo: "2026-10-05T11:00:00.000Z" });

      expect((await repository.findById(before.id))?.seenAt).not.toBeNull();
      expect((await repository.findById(at.id))?.seenAt).not.toBeNull();
      expect((await repository.findById(after.id))?.seenAt).toBeNull();
    });

    it("keeps the time an activity was first seen", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const firstSeenAt = new Date("2026-10-01T09:00:00.000Z");
      const seen = await seed(owner.id, { seenAt: firstSeenAt });

      await repository.accessibleBy(owner.ability, "update").markSeen({ ids: [seen.id] });

      expect((await repository.findById(seen.id))?.seenAt).toBe(firstSeenAt.toISOString());
    });

    it("marks seen only the activities of the feed it is given", async () => {
      const { repository, createUser, seedFeeds } = setup();
      const owner = await createUser();
      const { team, inTeam, inPersonal, unfiled } = await seedFeeds(owner.id);

      await repository
        .accessibleBy(owner.ability, "update")
        .markSeen({ upTo: new Date().toISOString() }, { organizationId: team.id, organizationType: "team" });

      expect((await repository.findById(inTeam.id))?.seenAt).not.toBeNull();
      expect((await repository.findById(inPersonal.id))?.seenAt).toBeNull();
      expect((await repository.findById(unfiled.id))?.seenAt).toBeNull();
    });

    it("marks seen and counts only what concerns the deployments of the projects a feed is narrowed to", async () => {
      const { repository, createUser, seedProjectFeed } = setup();
      const owner = await createUser();
      const { feed, aboutProject, aboutOtherProject, walletAlert } = await seedProjectFeed(owner.id);

      expect(await repository.accessibleBy(owner.ability, "read").countUnseen(feed)).toBe(1);

      await repository.accessibleBy(owner.ability, "update").markSeen({ upTo: new Date().toISOString() }, feed);

      expect((await repository.findById(aboutProject.id))?.seenAt).not.toBeNull();
      expect((await repository.findById(aboutOtherProject.id))?.seenAt).toBeNull();
      expect((await repository.findById(walletAlert.id))?.seenAt).toBeNull();
    });
  });

  describe("create", () => {
    it("records a row written without an initiator as the user's own and without a dedupe key", async () => {
      const { repository, createUser } = setup();
      const owner = await createUser();

      const created = await repository.create({ userId: owner.id, type: "deployment_close", status: "succeeded", meta: { dseq: "1001" } });

      expect(await repository.findById(created.id)).toMatchObject({ initiator: "user", dedupeKey: null });
    });

    it("refuses a second row of the user holding a dedupe key already held", async () => {
      const { createUser, seed } = setup();
      const owner = await createUser();
      const dedupeKey = deploymentCloseDedupeKeyOf({ owner: OWNER, dseq: "1001" });
      await seed(owner.id, { status: "pending", meta: { dseq: "1001" }, dedupeKey });

      await expect(seed(owner.id, { status: "succeeded", meta: { dseq: "1001" }, dedupeKey })).rejects.toSatisfy(isDedupeKeyTaken);
    });
  });

  describe("createUnlessDuplicate", () => {
    it("writes a row whose dedupe key none of the user's rows holds", async () => {
      const { repository, createUser } = setup();
      const owner = await createUser();
      const dedupeKey = deploymentCloseDedupeKeyOf({ owner: OWNER, dseq: "1001" });

      const created = await repository.createUnlessDuplicate({
        userId: owner.id,
        type: "deployment_close",
        status: "succeeded",
        initiator: "system",
        meta: { dseq: "1001", reason: "trial_ended" },
        dedupeKey
      });

      expect(await repository.find({ userId: owner.id })).toEqual([created]);
      expect(created).toMatchObject({ initiator: "system", meta: { dseq: "1001", reason: "trial_ended" }, dedupeKey });
    });

    it("writes nothing when another of the user's rows already holds the dedupe key, and leaves that row as it was", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const dedupeKey = deploymentCloseDedupeKeyOf({ owner: OWNER, dseq: "1001" });
      const usersClose = await seed(owner.id, { status: "pending", meta: { dseq: "1001" }, dedupeKey });

      const created = await repository.createUnlessDuplicate({
        userId: owner.id,
        type: "deployment_close",
        status: "succeeded",
        initiator: "system",
        meta: { dseq: "1001", reason: "runtime_limit_reached" },
        dedupeKey
      });

      expect(created).toBeUndefined();
      expect(await repository.find({ userId: owner.id })).toEqual([usersClose]);
      expect(await repository.findOneBy({ userId: owner.id, dedupeKey })).toEqual(usersClose);
    });

    it("lets each user hold the same dedupe key, since each user's feed reports a close for itself", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const stranger = await createUser();
      const dedupeKey = deploymentCloseDedupeKeyOf({ owner: OWNER, dseq: "1001" });
      await seed(stranger.id, { meta: { dseq: "1001" }, dedupeKey });

      const created = await repository.createUnlessDuplicate({
        userId: owner.id,
        type: "deployment_close",
        status: "succeeded",
        initiator: "user",
        meta: { dseq: "1001" },
        dedupeKey
      });

      expect(created).toMatchObject({ userId: owner.id, dedupeKey });
    });

    it("records the closes of two wallets' deployments that share a dseq apart, since a dseq only names a deployment within its owner", async () => {
      const { repository, createUser } = setup();
      const member = await createUser();
      const personalClose = deploymentCloseDedupeKeyOf({ owner: OWNER, dseq: "1001" });
      const teamClose = deploymentCloseDedupeKeyOf({ owner: "akash1team", dseq: "1001" });
      const systemClose = { userId: member.id, type: "deployment_close" as const, status: "succeeded" as const, initiator: "system" as const };

      await repository.createUnlessDuplicate({ ...systemClose, meta: { dseq: "1001", reason: "no_lease" }, dedupeKey: personalClose });
      await repository.createUnlessDuplicate({ ...systemClose, meta: { dseq: "1001", reason: "runtime_limit_reached" }, dedupeKey: teamClose });

      expect((await repository.find({ userId: member.id })).map(activity => activity.dedupeKey).sort()).toEqual([personalClose, teamClose].sort());
    });

    it("never holds back a row without a dedupe key, so every failed attempt keeps its own row", async () => {
      const { repository, createUser } = setup();
      const owner = await createUser();
      const failedAttempt = { userId: owner.id, type: "deployment_close" as const, status: "failed" as const, initiator: "user" as const, dedupeKey: null };

      await repository.createUnlessDuplicate({ ...failedAttempt, meta: { dseq: "1001", error: { code: "close_failed", message: "First" } } });
      await repository.createUnlessDuplicate({ ...failedAttempt, meta: { dseq: "1001", error: { code: "close_failed", message: "Second" } } });

      expect(await repository.count({ userId: owner.id })).toBe(2);
    });

    it("writes an alert once however often it is reported", async () => {
      const { repository, createUser } = setup();
      const owner = await createUser();
      const alert = alertOf(owner.id, { type: "wallet_balance_alert", dedupeKey: `wallet_balance_alert.${faker.string.uuid()}.1200` });

      const first = await repository.createUnlessDuplicate(alert);
      const repeat = await repository.createUnlessDuplicate(alert);

      expect(repeat).toBeUndefined();
      expect(await repository.find({ userId: owner.id })).toEqual([first]);
    });

    it("keeps the close of a deployment as its only row when its deployment-closed alert reports the same key", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const dedupeKey = deploymentCloseDedupeKeyOf({ owner: OWNER, dseq: "1001" });
      const close = await seed(owner.id, { meta: { dseq: "1001" }, dedupeKey });

      const created = await repository.createUnlessDuplicate(alertOf(owner.id, { type: "deployment_closed_alert", dedupeKey, dseq: "1001" }));

      expect(created).toBeUndefined();
      expect(await repository.find({ userId: owner.id })).toEqual([close]);
    });
  });

  describe("isUnknownUser", () => {
    it("recognises a write refused because no user has the row's user id", async () => {
      const { repository } = setup();

      await expect(
        repository.createUnlessDuplicate(alertOf(faker.string.uuid(), { type: "wallet_balance_alert", dedupeKey: "unknown-user" }))
      ).rejects.toSatisfy(isUnknownUser);
    });

    it("does not take a write refused for a taken dedupe key for one", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const dedupeKey = deploymentCloseDedupeKeyOf({ owner: OWNER, dseq: "1001" });
      await seed(owner.id, { meta: { dseq: "1001" }, dedupeKey });

      await expect(repository.create(alertOf(owner.id, { type: "deployment_closed_alert", dedupeKey }))).rejects.toSatisfy(
        (error: unknown) => !isUnknownUser(error)
      );
    });
  });

  describe("updateByIdIfStatusIn", () => {
    it("frees the dedupe key of a close settled as failed, so the next close of the deployment can hold it", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const dedupeKey = deploymentCloseDedupeKeyOf({ owner: OWNER, dseq: "1001" });
      const gaveUp = await seed(owner.id, { status: "pending", meta: { dseq: "1001" }, dedupeKey });

      await repository.updateByIdIfStatusIn(gaveUp.id, ["pending"], { status: "failed", meta: { dseq: "1001" }, dedupeKey: null });
      const retried = await repository.createUnlessDuplicate({
        userId: owner.id,
        type: "deployment_close",
        status: "pending",
        initiator: "user",
        meta: { dseq: "1001" },
        dedupeKey
      });

      expect(retried).toMatchObject({ dedupeKey });
      expect(await repository.findById(gaveUp.id)).toMatchObject({ status: "failed", dedupeKey: null });
    });

    it("refuses to settle a row onto a dedupe key another row holds, leaving the row as it was", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const dedupeKey = deploymentCloseDedupeKeyOf({ owner: OWNER, dseq: "1001" });
      const gaveUp = await seed(owner.id, { status: "failed", meta: { dseq: "1001" } });
      await seed(owner.id, { status: "pending", meta: { dseq: "1001" }, dedupeKey });

      await expect(
        repository.updateByIdIfStatusIn(gaveUp.id, ["pending", "failed"], { status: "succeeded", meta: { dseq: "1001" }, dedupeKey })
      ).rejects.toSatisfy(isDedupeKeyTaken);

      expect(await repository.findById(gaveUp.id)).toMatchObject({ status: "failed", dedupeKey: null });
    });

    it("updates the activity only while it is in one of the given statuses", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const failed = await seed(owner.id, { status: "failed" });
      const succeeded = await seed(owner.id, { status: "succeeded" });
      const outcome = { status: "succeeded" as const, meta: { dseq: "100" } };

      await repository.updateByIdIfStatusIn(failed.id, ["pending", "failed"], outcome);
      await repository.updateByIdIfStatusIn(succeeded.id, ["pending", "failed"], { status: "failed", meta: { dseq: "200" } });

      expect(await repository.findById(failed.id)).toMatchObject(outcome);
      expect(await repository.findById(succeeded.id)).toMatchObject({ status: "succeeded", meta: succeeded.meta });
    });

    it("answers with the activity it moved, and with nothing when it moved none", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const pending = await seed(owner.id, { status: "pending", initiator: "system", createdAt: new Date("2026-10-05T10:00:00.000Z") });

      const settled = await repository.updateByIdIfStatusIn(pending.id, ["pending"], { status: "failed" });
      const settledAgain = await repository.updateByIdIfStatusIn(pending.id, ["pending"], { status: "succeeded" });

      expect(settled).toMatchObject({ id: pending.id, status: "failed", initiator: "system", createdAt: "2026-10-05T10:00:00.000Z" });
      expect(settledAgain).toBeUndefined();
    });

    it("updates no activity but the one with the given id", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const target = await seed(owner.id, { status: "pending" });
      const bystander = await seed(owner.id, { status: "pending" });

      await repository.updateByIdIfStatusIn(target.id, ["pending"], { status: "succeeded" });

      expect(await repository.findById(target.id)).toMatchObject({ status: "succeeded" });
      expect(await repository.findById(bystander.id)).toMatchObject({ status: "pending" });
    });
  });

  describe("deleteSettledCreatedBefore", () => {
    it("deletes succeeded and failed activities created before the cutoff and keeps pending and newer ones", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const stranger = await createUser();
      const oldSucceeded = await seed(owner.id, { status: "succeeded", createdAt: new Date("2019-12-01T00:00:00.000Z") });
      const oldFailed = await seed(stranger.id, { status: "failed", createdAt: new Date("2019-12-02T00:00:00.000Z") });
      const oldPending = await seed(owner.id, { status: "pending", createdAt: new Date("2019-11-01T00:00:00.000Z") });
      const atCutoff = await seed(owner.id, { status: "succeeded", createdAt: new Date("2020-01-01T00:00:00.000Z") });
      const newer = await seed(owner.id, { status: "failed", createdAt: new Date("2020-01-02T00:00:00.000Z") });

      const deleted = await repository.deleteSettledCreatedBefore(new Date("2020-01-01T00:00:00.000Z"), 100);

      expect(deleted).toBe(2);
      expect(await repository.findById(oldSucceeded.id)).toBeUndefined();
      expect(await repository.findById(oldFailed.id)).toBeUndefined();
      expect(await repository.findById(oldPending.id)).toEqual(oldPending);
      expect(await repository.findById(atCutoff.id)).toEqual(atCutoff);
      expect(await repository.findById(newer.id)).toEqual(newer);
    });

    it("deletes at most the given number of activities a call, oldest first", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const newest = await seed(owner.id, { createdAt: new Date("2017-03-01T00:00:00.000Z") });
      const oldest = await seed(owner.id, { createdAt: new Date("2017-01-01T00:00:00.000Z") });
      const middle = await seed(owner.id, { createdAt: new Date("2017-02-01T00:00:00.000Z") });
      const cutoff = new Date("2018-01-01T00:00:00.000Z");

      const firstBatch = await repository.deleteSettledCreatedBefore(cutoff, 2);
      const remaining = await Promise.all([oldest, middle, newest].map(activity => repository.findById(activity.id)));
      const secondBatch = await repository.deleteSettledCreatedBefore(cutoff, 2);
      const thirdBatch = await repository.deleteSettledCreatedBefore(cutoff, 2);

      expect(firstBatch).toBe(2);
      expect(remaining).toEqual([undefined, undefined, newest]);
      expect([secondBatch, thirdBatch]).toEqual([1, 0]);
      expect(await repository.findById(newest.id)).toBeUndefined();
    });
  });

  describe("summarizePendingByType", () => {
    it("counts every user's activities still in progress by type and dates the oldest of them", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const stranger = await createUser();
      const pendingBefore = countPending(await repository.summarizePendingByType());
      await seed(owner.id, { status: "pending", createdAt: new Date("2016-03-01T08:00:00.000Z") });
      await seed(stranger.id, { status: "pending", createdAt: new Date("2015-06-01T12:30:00.123Z") });

      const summaries = await repository.summarizePendingByType();

      expect(summaries.find(summary => summary.type === "deployment_close")).toEqual({
        type: "deployment_close",
        count: pendingBefore + 2,
        oldestCreatedAt: new Date("2015-06-01T12:30:00.123Z")
      });
    });

    it("leaves settled activities out of the backlog, including the closes Console records for the system", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const before = await repository.summarizePendingByType();
      await seed(owner.id, { status: "succeeded", initiator: "system", createdAt: new Date("2010-01-01T00:00:00.000Z") });
      await seed(owner.id, { status: "failed", createdAt: new Date("2010-01-01T00:00:00.000Z") });

      expect(await repository.summarizePendingByType()).toEqual(before);
    });

    function countPending(summaries: PendingActivitySummary[]): number {
      return summaries.find(summary => summary.type === "deployment_close")?.count ?? 0;
    }
  });

  describe("hasSucceededSince", () => {
    const SINCE = "2026-10-05T10:00:00.000Z";
    const LATER = new Date("2026-10-05T10:05:00.000Z");

    it("finds the user's action on the deployment that succeeded later", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      await seed(owner.id, { type: "lease_create", status: "succeeded", meta: { dseq: "1001" }, createdAt: LATER });

      expect(await repository.hasSucceededSince({ userId: owner.id, type: "lease_create", dseq: "1001", since: SINCE })).toBe(true);
    });

    it.each([
      { differs: "only succeeded before it", overrides: { createdAt: new Date(SINCE) } },
      { differs: "is still pending", overrides: { status: "pending" as const } },
      { differs: "failed", overrides: { status: "failed" as const } },
      { differs: "is another kind of action", overrides: { type: "deployment_close" as const } },
      { differs: "is on another deployment", overrides: { meta: { dseq: "2002" } } }
    ])("finds nothing when the user's action $differs", async ({ overrides }) => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      await seed(owner.id, { type: "lease_create", status: "succeeded", meta: { dseq: "1001" }, createdAt: LATER, ...overrides });

      expect(await repository.hasSucceededSince({ userId: owner.id, type: "lease_create", dseq: "1001", since: SINCE })).toBe(false);
    });

    it("finds nothing in another user's activities", async () => {
      const { repository, createUser, seed } = setup();
      const owner = await createUser();
      const stranger = await createUser();
      await seed(stranger.id, { type: "lease_create", status: "succeeded", meta: { dseq: "1001" }, createdAt: LATER });

      expect(await repository.hasSucceededSince({ userId: owner.id, type: "lease_create", dseq: "1001", since: SINCE })).toBe(false);
    });
  });

  function setup() {
    const repository = container.resolve(ActivityRepository);
    const userRepository = container.resolve(UserRepository);
    const abilityService = container.resolve(AbilityService);
    const executionContextService = container.resolve(ExecutionContextService);

    async function createUser() {
      const user = await userRepository.create({ userId: faker.string.uuid() });
      const ability = await executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext());
        return abilityService.getAbilityFor("REGULAR_USER", user);
      });

      return { id: user.id, ability };
    }

    async function seed(
      userId: string,
      overrides: {
        type?: ActivityType;
        status?: ActivityStatus;
        initiator?: ActivityInitiator;
        createdAt?: Date;
        seenAt?: Date;
        meta?: ActivityMeta;
        dedupeKey?: string;
        organizationId?: string;
      } = {}
    ) {
      return await repository.create({ userId, type: "deployment_close", status: "succeeded", meta: { dseq: faker.string.numeric(6) }, ...overrides });
    }

    async function seedProjectFeed(userId: string) {
      const { organization: team, project } = await seedOrganizationWithOwner();
      const otherProject = await seedProject({ organizationId: team.id });
      const inProject = await seedDeploymentSetting({ userId, organizationId: team.id, projectId: project.id });
      const inOtherProject = await seedDeploymentSetting({ userId, organizationId: team.id, projectId: otherProject.id });
      const aboutProject = await seed(userId, { organizationId: team.id, meta: { dseq: inProject.dseq } });
      const aboutOtherProject = await seed(userId, { organizationId: team.id, meta: { dseq: inOtherProject.dseq } });
      const walletAlert = await seed(userId, {
        organizationId: team.id,
        type: "wallet_balance_alert",
        status: "info",
        meta: { summary: "Wallet balance is low" }
      });
      const feed: ActivityFeed = { organizationId: team.id, organizationType: "team", projectIds: [project.id] };

      return { feed, aboutProject, aboutOtherProject, walletAlert };
    }

    async function seedFeeds(userId: string) {
      const team = await seedOrganization({ type: "team" });
      const personal = await seedOrganization({ type: "personal", createdByUserId: userId });
      const inTeam = await seed(userId, { organizationId: team.id, createdAt: new Date("2026-10-05T10:00:00.000Z") });
      const inPersonal = await seed(userId, { organizationId: personal.id, createdAt: new Date("2026-10-05T11:00:00.000Z") });
      const unfiled = await seed(userId, { createdAt: new Date("2026-10-05T12:00:00.000Z") });

      return { team, personal, inTeam, inPersonal, unfiled };
    }

    async function seedBuildLease(userId: string) {
      const organization = await seedOrganization({ type: "personal", createdByUserId: userId });
      const app = await seedApp({ userId, organizationId: organization.id });
      const dseq = faker.string.numeric(7);
      await seedAppBuild({ appId: app.id, buildRef: dseq });

      return { dseq };
    }

    return { repository, createUser, seed, seedFeeds, seedProjectFeed, seedBuildLease };
  }

  function alertOf(userId: string, { type, dedupeKey, dseq }: { type: AlertActivityType; dedupeKey: string; dseq?: string }) {
    return {
      userId,
      type,
      status: "info" as const,
      initiator: "system" as const,
      meta: { alertId: faker.string.uuid(), summary: "Something you asked to hear about happened", ...(dseq && { dseq }) },
      dedupeKey
    };
  }
});
