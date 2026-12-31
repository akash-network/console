import { type Job, JOB_NAME } from "@src/core";

export class ScheduleMissedTemplateWeekChecks implements Job {
  static readonly [JOB_NAME] = "ScheduleMissedTemplateWeekChecks";
  readonly name = ScheduleMissedTemplateWeekChecks[JOB_NAME];
  readonly version = 1;

  constructor(public readonly data: Record<string, never> = {}) {}
}

export const SCHEDULE_MISSED_TEMPLATE_WEEK_CHECKS_KEY = "scheduleMissedTemplateWeekChecks";
