import createError from "http-errors";

import type { ListTransactionFailureStatsQuery } from "@src/http-schemas/transaction-failure-stats.schema";
import { DEFAULT_FAILURE_STATS_DAYS, MAX_FAILURE_STATS_DAYS } from "@src/http-schemas/transaction-failure-stats.schema";

export interface FailureStatsWindow {
  from: Date;
  to: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The count scans every failed transaction in the window, so its span is capped to keep it under the api's statement timeout. */
export function resolveFailureStatsWindow({ from, to }: ListTransactionFailureStatsQuery, now: Date): FailureStatsWindow {
  const end = to === undefined ? now : new Date(to);
  const start = from === undefined ? new Date(end.getTime() - DEFAULT_FAILURE_STATS_DAYS * DAY_MS) : new Date(from);

  if (start >= end) {
    throw createError(400, "`from` must be before `to`");
  }
  if (end.getTime() - start.getTime() > MAX_FAILURE_STATS_DAYS * DAY_MS) {
    throw createError(400, `The window spans at most ${MAX_FAILURE_STATS_DAYS} days`);
  }
  return { from: start, to: end };
}
