import { type Job, JOB_NAME } from "@src/core";

export type StillRunningCheckpoint = "24h" | "7d";

export type StillRunningCheck = { deploymentSettingId: string; walletId: number; dseq: string; isTrial: boolean };

export class CheckTemplateDeploymentStillRunning implements Job {
  static readonly [JOB_NAME] = "CheckTemplateDeploymentStillRunning";
  readonly name = CheckTemplateDeploymentStillRunning[JOB_NAME];
  readonly version = 1;

  /** Carries `isTrial` from the lease, because a trial that converts before the check must still count as the trial deploy it was; a job queued without a checkpoint is a 24-hour check. */
  constructor(public readonly data: StillRunningCheck & { checkpoint?: StillRunningCheckpoint }) {}
}

export function checkTemplateDeploymentStillRunningKeyFor(deploymentSettingId: string, checkpoint: StillRunningCheckpoint = "24h"): string {
  return checkpoint === "24h"
    ? `checkTemplateDeploymentStillRunning.${deploymentSettingId}`
    : `checkTemplateDeploymentStillRunning.${checkpoint}.${deploymentSettingId}`;
}
