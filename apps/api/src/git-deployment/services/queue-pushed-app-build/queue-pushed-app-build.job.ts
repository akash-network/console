import { type Job, JOB_NAME } from "@src/core";
import type { GithubCommit } from "@src/git-deployment/services/github/github.service";

/** GitHub does not send a failed delivery again on its own, so a push is kept as a job that is retried until its App is free. */
export class QueuePushedAppBuild implements Job {
  static readonly [JOB_NAME] = "QueuePushedAppBuild";
  readonly name = QueuePushedAppBuild[JOB_NAME];
  readonly version = 1;

  constructor(public readonly data: { appId: string; branch: string; commit: GithubCommit; receivedAt: string }) {}
}
