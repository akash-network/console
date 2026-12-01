import type { Job } from "@src/core";
import { JOB_NAME } from "@src/core";
import type { UserOutput } from "@src/user/repositories";

export class BlockEmailDomainOfTerminatedAccount implements Job {
  static readonly [JOB_NAME] = "BlockEmailDomainOfTerminatedAccount";
  public readonly name = BlockEmailDomainOfTerminatedAccount[JOB_NAME];
  public readonly version = 1;

  constructor(public readonly data: { userId: UserOutput["id"] }) {}
}

/** Keyed by user, so terminating the same account twice evaluates its domain once while the first job is pending. */
export function blockEmailDomainOfTerminatedAccountKeyFor(userId: UserOutput["id"]): string {
  return `blockEmailDomainOfTerminatedAccount.${userId}`;
}
