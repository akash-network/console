import { type Job, JOB_NAME } from "@src/core";

export class SendYearRecap implements Job {
  static readonly [JOB_NAME] = "SendYearRecap";
  readonly name = SendYearRecap[JOB_NAME];
  readonly version = 1;

  constructor(public readonly data: { userId: string; address: string; year: number; builders: number; topPercent: number }) {}
}

export function sendYearRecapKeyFor(year: number, userId: string): string {
  return `year-recap:${year}:${userId}`;
}
