import { describe, expect, it } from "bun:test";

import {
  canRollBackTo,
  commitTitleOf,
  durationSecondsOf,
  formatDuration,
  githubUrlOf,
  isUnfinishedBuild,
  shortShaOf,
  statusViewOf,
  triggerLabelOf
} from "./appBuild";

import { buildAppBuild } from "@tests/seeders/app";

const COMMIT_SHA = "8f3c2a91d04e5b6c7a8d9e0f1a2b3c4d5e6f7a8b";

describe(statusViewOf.name, () => {
  it.each([
    { status: "queued", label: "Queued", tone: "progress" },
    { status: "building", label: "Building", tone: "progress" },
    { status: "deploying", label: "Deploying", tone: "progress" },
    { status: "ready", label: "Ready", tone: "success" },
    { status: "failed", label: "Failed", tone: "danger" },
    { status: "cancelled", label: "Cancelled", tone: "muted" }
  ] as const)("labels a $status build $label with the $tone tone", ({ status, label, tone }) => {
    expect(statusViewOf(status)).toEqual({ label, tone });
  });
});

describe(triggerLabelOf.name, () => {
  it.each([
    { trigger: "import", label: "First deploy" },
    { trigger: "push", label: "Push" },
    { trigger: "manual", label: "Redeploy" },
    { trigger: "rollback", label: "Rollback" }
  ] as const)("names a build started by $trigger as $label", ({ trigger, label }) => {
    expect(triggerLabelOf(trigger)).toBe(label);
  });
});

describe(isUnfinishedBuild.name, () => {
  it.each(["queued", "building", "deploying"] as const)("reads a %s build as unfinished", status => {
    expect(isUnfinishedBuild({ status })).toBe(true);
  });

  it.each(["ready", "failed", "cancelled"] as const)("reads a %s build as finished", status => {
    expect(isUnfinishedBuild({ status })).toBe(false);
  });

  it("reads a missing build as not unfinished", () => {
    expect(isUnfinishedBuild(null)).toBe(false);
    expect(isUnfinishedBuild(undefined)).toBe(false);
  });
});

describe(shortShaOf.name, () => {
  it("keeps the first seven characters of a commit sha", () => {
    expect(shortShaOf(COMMIT_SHA)).toBe("8f3c2a9");
  });

  it("keeps a sha shorter than seven characters whole", () => {
    expect(shortShaOf("8f3c2a")).toBe("8f3c2a");
  });
});

describe(commitTitleOf.name, () => {
  it("returns the first line of the commit message, trimmed", () => {
    expect(commitTitleOf({ commitMessage: "  Add a health check  \n\nThe probe hits /healthz.", commitSha: COMMIT_SHA })).toBe("Add a health check");
  });

  it("returns a single line commit message as it is", () => {
    expect(commitTitleOf({ commitMessage: "Fix the build", commitSha: COMMIT_SHA })).toBe("Fix the build");
  });

  it("falls back to the short sha when there is no commit message", () => {
    expect(commitTitleOf({ commitMessage: null, commitSha: COMMIT_SHA })).toBe("8f3c2a9");
  });

  it("falls back to the short sha when the first line of the commit message is blank", () => {
    expect(commitTitleOf({ commitMessage: "   \nAdd a health check", commitSha: COMMIT_SHA })).toBe("8f3c2a9");
  });
});

describe(canRollBackTo.name, () => {
  it("allows rolling back to a ready build with an image that production is not running", () => {
    expect(canRollBackTo(buildAppBuild({ status: "ready", hasImage: true, isProduction: false }))).toBe(true);
  });

  it.each(["queued", "building", "deploying", "failed", "cancelled"] as const)("refuses rolling back to a %s build", status => {
    expect(canRollBackTo(buildAppBuild({ status, hasImage: true, isProduction: false }))).toBe(false);
  });

  it("refuses rolling back to a build without an image", () => {
    expect(canRollBackTo(buildAppBuild({ status: "ready", hasImage: false, isProduction: false }))).toBe(false);
  });

  it("refuses rolling back to the build production is running", () => {
    expect(canRollBackTo(buildAppBuild({ status: "ready", hasImage: true, isProduction: true }))).toBe(false);
  });
});

describe(durationSecondsOf.name, () => {
  it("returns the seconds between the start and the end of a build", () => {
    expect(durationSecondsOf({ startedAt: "2026-12-05T10:00:00.000Z", finishedAt: "2026-12-05T10:01:35.000Z" })).toBe(95);
  });

  it("rounds the duration to the nearest second", () => {
    expect(durationSecondsOf({ startedAt: "2026-12-05T10:00:00.000Z", finishedAt: "2026-12-05T10:00:01.600Z" })).toBe(2);
  });

  it("returns zero when the clock reports an end before the start", () => {
    expect(durationSecondsOf({ startedAt: "2026-12-05T10:00:05.000Z", finishedAt: "2026-12-05T10:00:00.000Z" })).toBe(0);
  });

  it("returns undefined for a build that has not started", () => {
    expect(durationSecondsOf({ startedAt: null, finishedAt: "2026-12-05T10:00:00.000Z" })).toBeUndefined();
  });

  it("returns undefined for a build that has not finished", () => {
    expect(durationSecondsOf({ startedAt: "2026-12-05T10:00:00.000Z", finishedAt: null })).toBeUndefined();
  });
});

describe(formatDuration.name, () => {
  it("formats less than a minute in seconds", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(59)).toBe("59s");
  });

  it("formats a minute or more in minutes and seconds", () => {
    expect(formatDuration(60)).toBe("1m 0s");
    expect(formatDuration(125)).toBe("2m 5s");
  });
});

describe(githubUrlOf.name, () => {
  it("links to the repository on GitHub", () => {
    expect(githubUrlOf("akash-network/console")).toBe("https://github.com/akash-network/console");
  });

  it("links to the commit on GitHub when a sha is given", () => {
    expect(githubUrlOf("akash-network/console", COMMIT_SHA)).toBe(`https://github.com/akash-network/console/commit/${COMMIT_SHA}`);
  });
});
