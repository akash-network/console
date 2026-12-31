import type { Job } from "@src/core";
import { JOB_NAME } from "@src/core";
import type { UserOutput } from "@src/user/repositories";

export class FollowUpTrialActivation implements Job {
  static readonly [JOB_NAME] = "FollowUpTrialActivation";
  public readonly name = FollowUpTrialActivation[JOB_NAME];
  public readonly version = 1;

  constructor(
    public readonly data: {
      userId: UserOutput["id"];
      requestedAt: string;
      attempt: number;
    }
  ) {}
}
