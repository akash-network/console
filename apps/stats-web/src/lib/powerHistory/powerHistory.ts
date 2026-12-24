import type { RangeKey, SeriesPoint } from "@/lib/series/series";
import { daysOf } from "@/lib/series/series";

/** More days than the chain has, which the API reads as the whole history. */
const WHOLE_HISTORY_DAYS = 10_000;

export function historyDaysOf(range: RangeKey) {
  return daysOf(range) || WHOLE_HISTORY_DAYS;
}

/** Leaves out the points without a value, such as a share of an empty active set. */
export function toHistorySeries<T extends { day: string }>(points: T[], valueOf: (point: T) => number | null): SeriesPoint[] {
  return points.flatMap(point => {
    const value = valueOf(point);
    return value === null ? [] : [{ time: Date.parse(point.day), value }];
  });
}
