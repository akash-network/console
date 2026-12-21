import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";

import type { AppBuildService } from "@src/git-deployment/services/app-build/app-build.service";
import { QueuePushedAppBuildHandler } from "./queue-pushed-app-build.handler";
import { QueuePushedAppBuild } from "./queue-pushed-app-build.job";

import { createGithubCommit } from "@test/seeders/git-deployment.seeder";

describe(QueuePushedAppBuildHandler.name, () => {
  it("accepts the pushed-build job and needs no permission", () => {
    const { handler } = setup();

    expect(handler.accepts).toBe(QueuePushedAppBuild);
    expect(handler.requiresPermission()).toEqual([]);
  });

  it("queues a build of the pushed commit", async () => {
    const { handler, appBuildService } = setup();
    const push = { appId: faker.string.uuid(), branch: "main", commit: createGithubCommit(), receivedAt: "2026-12-01T10:00:00.000Z", version: 1 as const };

    await handler.handle(push);

    expect(appBuildService.queuePushed).toHaveBeenCalledWith(push);
  });

  it("fails when the build cannot be queued yet, so the job is tried again", async () => {
    const { handler, appBuildService } = setup();
    appBuildService.queuePushed.mockRejectedValue(new Error("busy"));

    await expect(
      handler.handle({ appId: faker.string.uuid(), branch: "main", commit: createGithubCommit(), receivedAt: "2026-12-01T10:00:00.000Z", version: 1 })
    ).rejects.toThrow("busy");
  });

  function setup() {
    const appBuildService = mock<AppBuildService>();

    return { handler: new QueuePushedAppBuildHandler(appBuildService), appBuildService };
  }
});
