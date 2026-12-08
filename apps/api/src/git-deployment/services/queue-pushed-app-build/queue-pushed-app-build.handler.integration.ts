import { asc, eq } from "drizzle-orm";
import { container } from "tsyringe";
import { afterEach, describe, expect, it } from "vitest";

import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { AdvanceAppBuildHandler } from "@src/git-deployment/services/advance-app-build/advance-app-build.handler";
import { AdvanceAppBuild } from "@src/git-deployment/services/advance-app-build/advance-app-build.job";
import { QueuePushedAppBuildHandler } from "./queue-pushed-app-build.handler";
import { QueuePushedAppBuild } from "./queue-pushed-app-build.job";

import { seedApp, seedAppBuild } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { createGithubCommit } from "@test/seeders/git-deployment.seeder";
import { deleteQueuedJobs, useJobWorkers } from "@test/services/job-queue-harness";

const EARLIER_PUSH_AT = "2026-12-01T10:00:00.000Z";
const LATER_PUSH_AT = "2026-12-01T10:00:01.000Z";

const jobWorkers = useJobWorkers(() => [container.resolve(AdvanceAppBuildHandler), container.resolve(QueuePushedAppBuildHandler)]);

describe(QueuePushedAppBuildHandler.name, () => {
  afterEach(async () => {
    await deleteQueuedJobs(AdvanceAppBuild[JOB_NAME]);
    await deleteQueuedJobs(QueuePushedAppBuild[JOB_NAME]);
  });

  it("builds the later push when the two pushes are handled in the order they arrived, both after waiting", async () => {
    const { handle, earlier, later, findBuilds } = await setup();

    await handle(earlier);
    await handle(later);

    expect(await findBuilds()).toEqual([
      expect.objectContaining({ commitSha: earlier.commit.sha, status: "cancelled", createdAt: new Date(EARLIER_PUSH_AT) }),
      expect.objectContaining({ commitSha: later.commit.sha, status: "queued", createdAt: new Date(LATER_PUSH_AT) })
    ]);
  });

  it("builds the later push when the earlier one is handled after it", async () => {
    const { handle, earlier, later, findBuilds } = await setup();

    await handle(later);
    await handle(earlier);

    expect(await findBuilds()).toEqual([expect.objectContaining({ commitSha: later.commit.sha, status: "queued", createdAt: new Date(LATER_PUSH_AT) })]);
  });

  it("builds both of two pushes that arrived in the same millisecond, leaving the one handled last queued", async () => {
    const { handle, later, pushOf, findBuilds } = await setup();
    const atTheSameMoment = pushOf(LATER_PUSH_AT);

    await handle(later);
    await handle(atTheSameMoment);

    const builds = await findBuilds();
    expect(builds).toHaveLength(2);
    expect(builds.find(({ commitSha }) => commitSha === later.commit.sha)).toMatchObject({ status: "cancelled" });
    expect(builds.find(({ commitSha }) => commitSha === atTheSameMoment.commit.sha)).toMatchObject({ status: "queued" });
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

    expect(await findBuilds()).toEqual([expect.objectContaining({ commitSha: later.commit.sha, status: "queued" })]);
  });

  async function setup() {
    await jobWorkers();
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const appBuildsTable = resolveTable("AppBuilds");
    const { user, organization, project } = await seedOrganizationWithOwner();
    const app = await seedApp({ organizationId: organization.id, projectId: project.id, userId: user.id, autoDeploy: true, productionBranch: "main" });
    const handler = container.resolve(QueuePushedAppBuildHandler);
    const pushOf = (receivedAt: string) => ({ appId: app.id, branch: "main", commit: createGithubCommit(), receivedAt, version: 1 as const });

    return {
      app,
      pushOf,
      earlier: pushOf(EARLIER_PUSH_AT),
      later: pushOf(LATER_PUSH_AT),
      handle: (push: ReturnType<typeof pushOf>) => handler.handle(push),
      findBuilds: () => db.select().from(appBuildsTable).where(eq(appBuildsTable.appId, app.id)).orderBy(asc(appBuildsTable.createdAt), asc(appBuildsTable.id))
    };
  }
});
