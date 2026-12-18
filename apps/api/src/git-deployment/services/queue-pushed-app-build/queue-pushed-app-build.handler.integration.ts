import { faker } from "@faker-js/faker";
import { asc, eq } from "drizzle-orm";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { APP_RUNTIME } from "@src/git-deployment/providers/app-runtime.provider";
import { AdvanceAppBuildHandler } from "@src/git-deployment/services/advance-app-build/advance-app-build.handler";
import { AdvanceAppBuild } from "@src/git-deployment/services/advance-app-build/advance-app-build.job";
import { PruneAppImagesHandler } from "@src/git-deployment/services/prune-app-images/prune-app-images.handler";
import { QueuePushedAppBuildHandler } from "./queue-pushed-app-build.handler";
import { QueuePushedAppBuild } from "./queue-pushed-app-build.job";

import { seedApp, seedAppBuild } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { createGithubCommit } from "@test/seeders/git-deployment.seeder";
import { FakeAppRuntime } from "@test/services/fake-app-runtime";
import { deleteQueuedJobs, expectJobCompleted, useJobWorkers } from "@test/services/job-queue-harness";

vi.hoisted(() => {
  process.env.GIT_DEPLOYMENTS_REGISTRY_HOST = "registry.git-deployments.test";
  process.env.GIT_DEPLOYMENTS_CALLBACK_BASE_URL = "https://console-api.git-deployments.test";
});

const EARLIER_PUSH_AT = "2026-12-01T10:00:00.000Z";
const LATER_PUSH_AT = "2026-12-01T10:00:01.000Z";
const JOB = QueuePushedAppBuild[JOB_NAME];
const NOT_REPLACED = ["queued", "building"];

container.register(APP_RUNTIME, { useValue: new FakeAppRuntime() });

const jobWorkers = useJobWorkers(() => [
  container.resolve(AdvanceAppBuildHandler),
  container.resolve(QueuePushedAppBuildHandler),
  container.resolve(PruneAppImagesHandler)
]);

describe(QueuePushedAppBuildHandler.name, () => {
  afterEach(async () => {
    await deleteQueuedJobs(AdvanceAppBuild[JOB_NAME]);
    await deleteQueuedJobs(JOB);
  });

  it("builds the later push when the two pushes are handled in the order they arrived, both after waiting", async () => {
    const { handle, earlier, later, findBuilds } = await setup();

    await handle(earlier);
    await handle(later);

    const [first, second] = await findBuilds();
    expect(first).toMatchObject({ commitSha: earlier.commit.sha, status: "cancelled", createdAt: new Date(EARLIER_PUSH_AT) });
    expect(second).toMatchObject({ commitSha: later.commit.sha, createdAt: new Date(LATER_PUSH_AT) });
    expect(NOT_REPLACED).toContain(second.status);
  });

  it("builds the later push when the earlier one is handled after it", async () => {
    const { handle, earlier, later, findBuilds } = await setup();

    await handle(later);
    await handle(earlier);

    const builds = await findBuilds();
    expect(builds).toEqual([expect.objectContaining({ commitSha: later.commit.sha, createdAt: new Date(LATER_PUSH_AT) })]);
    expect(NOT_REPLACED).toContain(builds[0].status);
  });

  it("builds both of two pushes that arrived in the same millisecond, leaving the one handled last in place", async () => {
    const { handle, later, pushOf, findBuilds } = await setup();
    const atTheSameMoment = pushOf(LATER_PUSH_AT);

    await handle(later);
    await handle(atTheSameMoment);

    const builds = await findBuilds();
    expect(builds).toHaveLength(2);
    expect(builds.find(({ commitSha }) => commitSha === later.commit.sha)).toMatchObject({ status: "cancelled" });
    expect(NOT_REPLACED).toContain(builds.find(({ commitSha }) => commitSha === atTheSameMoment.commit.sha)?.status);
  });

  it("keeps a build asked for by hand after the push arrived", async () => {
    const { app, handle, earlier, findBuilds } = await setup();
    const manual = await seedAppBuild({ appId: app.id, status: "queued", trigger: "manual" });

    await handle(earlier);

    expect(await findBuilds()).toEqual([expect.objectContaining({ id: manual.id, status: "queued" })]);
  });

  it("handles the same push twice without building it twice", async () => {
    const { handle, later, findBuilds } = await setup();

    await handle(later);
    await handle(later);

    const builds = await findBuilds();
    expect(builds).toEqual([expect.objectContaining({ commitSha: later.commit.sha })]);
    expect(NOT_REPLACED).toContain(builds[0].status);
  });

  async function setup() {
    const { enqueue, startWorkers } = await jobWorkers();
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const appBuildsTable = resolveTable("AppBuilds");
    const { user, organization, project } = await seedOrganizationWithOwner();
    const app = await seedApp({ organizationId: organization.id, projectId: project.id, userId: user.id, autoDeploy: true, productionBranch: "main" });
    const pushOf = (receivedAt: string) => ({ appId: app.id, branch: "main", commit: createGithubCommit(), receivedAt });

    async function handle(push: ReturnType<typeof pushOf>) {
      const singletonKey = `${push.commit.sha}.${faker.string.uuid()}`;
      await enqueue(new QueuePushedAppBuild(push), { singletonKey });
      await startWorkers();
      await expectJobCompleted(JOB, { singletonKey });
    }

    return {
      app,
      pushOf,
      handle,
      earlier: pushOf(EARLIER_PUSH_AT),
      later: pushOf(LATER_PUSH_AT),
      findBuilds: () => db.select().from(appBuildsTable).where(eq(appBuildsTable.appId, app.id)).orderBy(asc(appBuildsTable.createdAt), asc(appBuildsTable.id))
    };
  }
});
