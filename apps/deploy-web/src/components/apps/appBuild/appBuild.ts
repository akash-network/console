import type { paths } from "@akashnetwork/console-api-types";

export type App = paths["/v1/apps"]["get"]["responses"][200]["content"]["application/json"]["data"][number];
export type AppBuild = NonNullable<App["latestBuild"]>;
export type AppBuildStatus = AppBuild["status"];
export type RepositoryPreview = paths["/v1/app-repositories/preview"]["post"]["responses"][200]["content"]["application/json"]["data"];

type StatusView = { label: string; tone: "progress" | "success" | "danger" | "muted" };

const STATUS_VIEWS: Record<AppBuildStatus, StatusView> = {
  queued: { label: "Queued", tone: "progress" },
  building: { label: "Building", tone: "progress" },
  deploying: { label: "Deploying", tone: "progress" },
  ready: { label: "Ready", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "muted" }
};

const TRIGGER_LABELS: Record<AppBuild["trigger"], string> = {
  import: "First deploy",
  push: "Push",
  manual: "Redeploy",
  rollback: "Rollback"
};

/** The tab of a deployment page that holds what Git added to the deployment. */
export const BUILDS_TAB = "BUILDS";

const UNFINISHED_STATUSES: readonly AppBuildStatus[] = ["queued", "building", "deploying"];
const SHORT_SHA_LENGTH = 7;

export function statusViewOf(status: AppBuildStatus): StatusView {
  return STATUS_VIEWS[status];
}

export function triggerLabelOf(trigger: AppBuild["trigger"]): string {
  return TRIGGER_LABELS[trigger];
}

export function isUnfinishedBuild(build: Pick<AppBuild, "status"> | null | undefined): boolean {
  return !!build && UNFINISHED_STATUSES.includes(build.status);
}

export function shortShaOf(commitSha: string): string {
  return commitSha.slice(0, SHORT_SHA_LENGTH);
}

/** Commit messages are untrusted text of any length; only their first line is shown as a title. */
export function commitTitleOf(build: Pick<AppBuild, "commitMessage" | "commitSha">): string {
  return build.commitMessage?.split("\n")[0].trim() || shortShaOf(build.commitSha);
}

export function canRollBackTo(build: AppBuild): boolean {
  return build.status === "ready" && build.hasImage && !build.isProduction;
}

/** Undefined until the build has both started and ended. */
export function durationSecondsOf(build: Pick<AppBuild, "startedAt" | "finishedAt">): number | undefined {
  if (!build.startedAt || !build.finishedAt) return undefined;

  return Math.max(0, Math.round((Date.parse(build.finishedAt) - Date.parse(build.startedAt)) / 1000));
}

export function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);

  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

export function githubUrlOf(repository: string, commitSha?: string): string {
  return commitSha ? `https://github.com/${repository}/commit/${commitSha}` : `https://github.com/${repository}`;
}
