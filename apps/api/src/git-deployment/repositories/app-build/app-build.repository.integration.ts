import { ForbiddenError } from "@casl/ability";
import { describe, expect, it } from "bun:test";
import { subMinutes } from "date-fns";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";

import { AbilityService } from "@src/auth/services/ability/ability.service";
import type { ApiPgDatabase } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { AppBuildRepository } from "./app-build.repository";

import { seedApp, seedAppBuild } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

describe(AppBuildRepository.name, () => {
  describe("transition", () => {
    it("moves a build on from a status it names and returns the moved row", async () => {
      const { repository, app, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "queued" });
      const sibling = await seedAppBuild({ appId: app.id, status: "queued" });

      const moved = await repository.transition(build.id, ["queued", "building"], { status: "building", buildRef: "lease-1" });

      expect(moved).toMatchObject({ id: build.id, status: "building", buildRef: "lease-1" });
      expect(await findBuild(build.id)).toMatchObject({ status: "building", buildRef: "lease-1" });
      expect(await findBuild(sibling.id)).toEqual(sibling);
    });

    it("leaves a build that is no longer in a status it names untouched and returns nothing", async () => {
      const { repository, app, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "cancelled" });

      const moved = await repository.transition(build.id, ["building"], { status: "deploying", image: "registry.test/apps/a@sha256:1" });

      expect(moved).toBeUndefined();
      expect(await findBuild(build.id)).toEqual(build);
    });

    it("lets only one of two writers racing from the same status win", async () => {
      const { repository, app, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "building" });

      const results = await Promise.all([
        repository.transition(build.id, ["building"], { status: "deploying" }),
        repository.transition(build.id, ["building"], { status: "failed" })
      ]);
      const winners = results.filter(result => result !== undefined);

      expect(winners).toHaveLength(1);
      expect((await findBuild(build.id)).status).toBe(winners[0]?.status);
    });
  });

  describe("appendLogs", () => {
    it("appends chunks that start where the stored log ends and counts their bytes", async () => {
      const { repository, app, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "building" });

      const first = await repository.appendLogs(build.id, { receivedBytes: 0, text: "Fetching\n", chunkBytes: 9 });
      const second = await repository.appendLogs(build.id, { receivedBytes: 9, text: "Building\n", chunkBytes: 9 });

      expect([first, second]).toEqual([true, true]);
      expect(await findBuild(build.id)).toMatchObject({ logs: "Fetching\nBuilding\n", logsReceivedBytes: 18 });
    });

    it("ignores a chunk sent for an offset the log has already passed", async () => {
      const { repository, app, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "building", logs: "Fetching\n", logsReceivedBytes: 9 });

      const appended = await repository.appendLogs(build.id, { receivedBytes: 0, text: "Fetching\n", chunkBytes: 9 });

      expect(appended).toBe(false);
      expect(await findBuild(build.id)).toMatchObject({ logs: "Fetching\n", logsReceivedBytes: 9 });
    });

    it("stores one of two copies of a chunk arriving together", async () => {
      const { repository, app, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "building" });

      const results = await Promise.all([
        repository.appendLogs(build.id, { receivedBytes: 0, text: "Fetching\n", chunkBytes: 9 }),
        repository.appendLogs(build.id, { receivedBytes: 0, text: "Fetching\n", chunkBytes: 9 })
      ]);

      expect(results.sort()).toEqual([false, true]);
      expect(await findBuild(build.id)).toMatchObject({ logs: "Fetching\n", logsReceivedBytes: 9 });
    });

    it("counts the bytes the build sent even when none of their text is kept", async () => {
      const { repository, app, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "building" });

      await repository.appendLogs(build.id, { receivedBytes: 0, text: "", chunkBytes: 4096 });

      expect(await findBuild(build.id)).toMatchObject({ logs: "", logsReceivedBytes: 4096 });
    });
  });

  describe("touch", () => {
    it("records the build as heard from now and changes nothing else of it or of other builds", async () => {
      const { repository, app, findBuild } = await setup();
      const longAgo = subMinutes(new Date(), 10);
      const build = await seedAppBuild({ appId: app.id, status: "building", logs: "Fetching\n", logsReceivedBytes: 9, updatedAt: longAgo });
      const sibling = await seedAppBuild({ appId: app.id, status: "building", updatedAt: longAgo });

      await repository.touch(build.id);

      const touched = await findBuild(build.id);
      expect(touched).toEqual({ ...build, updatedAt: expect.any(Date) });
      expect(touched.updatedAt.getTime()).toBeGreaterThan(subMinutes(new Date(), 1).getTime());
      expect(await findBuild(sibling.id)).toEqual(sibling);
    });
  });

  describe("findUnfinishedByAppId", () => {
    it("returns the queued, building and deploying builds of the app only", async () => {
      const { repository, app, otherApp } = await setup();
      const unfinished = [
        await seedAppBuild({ appId: app.id, status: "queued" }),
        await seedAppBuild({ appId: app.id, status: "building" }),
        await seedAppBuild({ appId: app.id, status: "deploying" })
      ];
      await seedAppBuild({ appId: app.id, status: "ready" });
      await seedAppBuild({ appId: app.id, status: "failed" });
      await seedAppBuild({ appId: app.id, status: "cancelled" });
      await seedAppBuild({ appId: otherApp.id, status: "queued" });

      const builds = await repository.findUnfinishedByAppId(app.id);

      expect(builds.map(({ id }) => id).sort()).toEqual(unfinished.map(({ id }) => id).sort());
    });
  });

  describe("findNewestFirstByAppId", () => {
    it("returns the app's newest builds first, up to the limit", async () => {
      const { repository, app, otherApp } = await setup();
      const now = new Date();
      const oldest = await seedAppBuild({ appId: app.id, createdAt: subMinutes(now, 3) });
      const newest = await seedAppBuild({ appId: app.id, createdAt: subMinutes(now, 1) });
      const middle = await seedAppBuild({ appId: app.id, createdAt: subMinutes(now, 2) });
      await seedAppBuild({ appId: otherApp.id, createdAt: now });

      const [limited, all] = await Promise.all([repository.findNewestFirstByAppId(app.id, 2), repository.findNewestFirstByAppId(app.id, 10)]);

      expect(limited.map(({ id }) => id)).toEqual([newest.id, middle.id]);
      expect(all.map(({ id }) => id)).toEqual([newest.id, middle.id, oldest.id]);
    });

    it("leaves out the log, the report token hash and the registry secret hash", async () => {
      const { repository, app } = await setup();
      await seedAppBuild({ appId: app.id, logs: "Building\n", reportTokenHash: "a".repeat(64), registrySecretHash: "b".repeat(64) });

      const [build] = await repository.findNewestFirstByAppId(app.id, 1);

      expect(Object.keys(build)).not.toContain("logs");
      expect(Object.keys(build)).not.toContain("reportTokenHash");
      expect(Object.keys(build)).not.toContain("registrySecretHash");
      expect(build).toMatchObject({ appId: app.id, logsReceivedBytes: 0 });
    });
  });

  describe("accessibleBy", () => {
    it("refuses a caller's own rules, since builds are read through their app", async () => {
      const { repository, user, organization } = await setup();
      const executionContextService = container.resolve(ExecutionContextService);

      const narrowing = executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId: organization.id }));

        return repository.accessibleBy(container.resolve(AbilityService).getAbilityFor("REGULAR_USER", user), "read");
      });

      await expect(narrowing).rejects.toThrow(ForbiddenError);
    });
  });

  async function setup() {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const appBuildsTable = resolveTable("AppBuilds");
    const { user, organization } = await seedOrganizationWithOwner();
    const app = await seedApp({ organizationId: organization.id, userId: user.id });
    const otherApp = await seedApp({ organizationId: organization.id, userId: user.id });

    async function findBuild(id: string) {
      const [build] = await db.select().from(appBuildsTable).where(eq(appBuildsTable.id, id));

      return build;
    }

    return { repository: container.resolve(AppBuildRepository), app, otherApp, user, organization, findBuild };
  }
});
