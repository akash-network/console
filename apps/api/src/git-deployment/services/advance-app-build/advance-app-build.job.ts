import { type Job, JOB_NAME } from "@src/core";

export type AppBuildStep = "start" | "check" | "deploy" | "watch" | "expire" | "stop";

/** One queue for every step of a build, so the steps of all builds share one set of workers and one place to look. */
export class AdvanceAppBuild implements Job {
  static readonly [JOB_NAME] = "AdvanceAppBuild";
  readonly name = AdvanceAppBuild[JOB_NAME];
  readonly version = 1;

  constructor(public readonly data: { buildId: string; step: AppBuildStep; deadline?: string; buildRef?: string }) {}
}
