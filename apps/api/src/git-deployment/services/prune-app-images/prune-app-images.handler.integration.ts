import { subMinutes } from "date-fns";
import { eq } from "drizzle-orm";
import nock from "nock";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import type { AppBuildStatus } from "@src/git-deployment/model-schemas";
import { PruneAppImagesHandler } from "./prune-app-images.handler";
import { PruneAppImages, pruneAppImagesKeyFor } from "./prune-app-images.job";

import { seedApp, seedAppBuild } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { expectJobCompleted, useJobWorkers } from "@test/services/job-queue-harness";

const { REGISTRY_HOST } = vi.hoisted(() => {
  const settings = { REGISTRY_HOST: "registry.prune-app-images.test" };
  process.env.GIT_DEPLOYMENTS_REGISTRY_HOST = settings.REGISTRY_HOST;
  process.env.GIT_DEPLOYMENTS_RETAINED_IMAGES = "2";

  return settings;
});

const JOB = PruneAppImages[JOB_NAME];
const REGISTRY_ORIGIN = `https://${REGISTRY_HOST}`;
const NOW = new Date();

const jobWorkers = useJobWorkers(() => [container.resolve(PruneAppImagesHandler)]);

describe(PruneAppImagesHandler.name, () => {
  afterEach(() => {
    nock.cleanAll();
  });

  it("keeps production, the newest ready builds and unfinished builds, deletes every other manifest, and stops offering the pruned builds", async () => {
    const { app, seedBuild, setProduction, serveTags, expectDeleted, prune, findImageOf } = await setup();
    const production = await seedBuild({ status: "ready", minutesAgo: 50 });
    const pruned = await seedBuild({ status: "ready", minutesAgo: 40 });
    const olderTarget = await seedBuild({ status: "ready", minutesAgo: 30 });
    const failedAfterPush = await seedBuild({ status: "failed", minutesAgo: 25 });
    const newestTarget = await seedBuild({ status: "ready", minutesAgo: 20 });
    const building = await seedBuild({ status: "building", minutesAgo: 1, withImage: false });
    const strayDigest = digestOf("5");
    const buildingDigest = digestOf("6");
    await setProduction(production.id);
    serveTags({
      [newestTarget.id]: newestTarget.digest,
      [pruned.id]: pruned.digest,
      [building.id]: buildingDigest,
      side: strayDigest,
      latest: newestTarget.digest
    });
    const deletions = expectDeleted([pruned.digest, strayDigest, failedAfterPush.digest]);

    await prune(app.id);

    expect(deletions.isDone()).toBe(true);
    expect(await findImageOf(pruned.id)).toBeNull();
    expect(await findImageOf(failedAfterPush.id)).toBeNull();
    expect(await findImageOf(production.id)).toBe(production.image);
    expect(await findImageOf(olderTarget.id)).toBe(olderTarget.image);
    expect(await findImageOf(newestTarget.id)).toBe(newestTarget.image);
  });

  it("deletes everything in the repository of an App that no longer exists", async () => {
    const { app, seedBuild, serveTags, expectDeleted, prune, deleteApp } = await setup();
    const ready = await seedBuild({ status: "ready", minutesAgo: 10 });
    await deleteApp(app.id);
    serveTags({ [ready.id]: ready.digest, side: digestOf("7") });
    const deletions = expectDeleted([ready.digest, digestOf("7")]);

    await prune(app.id);

    expect(deletions.isDone()).toBe(true);
  });

  it("completes without retrying when the registry keeps deletion turned off, asking only once", async () => {
    const { app, serveTags, prune } = await setup();
    serveTags({ first: digestOf("8"), second: digestOf("9") });
    const refused = nock(REGISTRY_ORIGIN)
      .delete(`/v2/apps/${app.id}/manifests/${digestOf("8")}`)
      .reply(405);
    const neverAsked = nock(REGISTRY_ORIGIN)
      .delete(`/v2/apps/${app.id}/manifests/${digestOf("9")}`)
      .reply(202);

    const job = await prune(app.id);

    expect(refused.isDone()).toBe(true);
    expect(neverAsked.isDone()).toBe(false);
    expect(job.retry_count).toBe(0);
  });

  it("treats a manifest already gone as deleted", async () => {
    const { app, serveTags, prune } = await setup();
    serveTags({ side: digestOf("a") });
    const gone = nock(REGISTRY_ORIGIN)
      .delete(`/v2/apps/${app.id}/manifests/${digestOf("a")}`)
      .reply(404);

    const job = await prune(app.id);

    expect(gone.isDone()).toBe(true);
    expect(job.retry_count).toBe(0);
  });

  async function setup() {
    const { enqueue, startWorkers } = await jobWorkers();
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const appsTable = resolveTable("Apps");
    const appBuildsTable = resolveTable("AppBuilds");
    const { user, organization, project } = await seedOrganizationWithOwner();
    const app = await seedApp({ organizationId: organization.id, projectId: project.id, userId: user.id });
    let digestSeed = 0;

    async function seedBuild(input: { status: AppBuildStatus; minutesAgo: number; withImage?: boolean }) {
      const digest = digestOf((digestSeed++).toString(16));
      const image = input.withImage === false ? null : `${REGISTRY_HOST}/apps/${app.id}@${digest}`;
      const build = await seedAppBuild({ appId: app.id, status: input.status, image, createdAt: subMinutes(NOW, input.minutesAgo) });

      return { ...build, digest };
    }

    async function setProduction(buildId: string) {
      await db.update(appsTable).set({ productionBuildId: buildId }).where(eq(appsTable.id, app.id));
    }

    async function deleteApp(appId: string) {
      await db.delete(appsTable).where(eq(appsTable.id, appId));
    }

    function serveTags(tags: Record<string, string>) {
      const registry = nock(REGISTRY_ORIGIN)
        .get(`/v2/apps/${app.id}/tags/list`)
        .query({ n: "100" })
        .reply(200, { name: `apps/${app.id}`, tags: Object.keys(tags) });

      for (const [tag, digest] of Object.entries(tags)) {
        registry.head(`/v2/apps/${app.id}/manifests/${tag}`).reply(200, undefined, { "Docker-Content-Digest": digest });
      }
    }

    function expectDeleted(digests: string[]) {
      const registry = nock(REGISTRY_ORIGIN);

      for (const digest of digests) {
        registry.delete(`/v2/apps/${app.id}/manifests/${digest}`).reply(202);
      }

      return registry;
    }

    async function prune(appId: string) {
      const singletonKey = pruneAppImagesKeyFor(appId);
      await enqueue(new PruneAppImages({ appId }), { singletonKey });
      await startWorkers();

      return await expectJobCompleted(JOB, { singletonKey });
    }

    async function findImageOf(buildId: string) {
      const [build] = await db.select({ image: appBuildsTable.image }).from(appBuildsTable).where(eq(appBuildsTable.id, buildId));

      return build.image;
    }

    return { app, seedBuild, setProduction, deleteApp, serveTags, expectDeleted, prune, findImageOf };
  }
});

function digestOf(seed: string) {
  return `sha256:${seed.padStart(64, "0")}`;
}
