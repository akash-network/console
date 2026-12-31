import { addDays, listShownDays } from "@src/lib/shown-days/shown-days";

export interface ClosedDay {
  day: string;
  closeHeight: number;
}

export interface DayPoint {
  day: string;
  dayCount: number;
  fromHeight: number;
}

/** `closedDays` is in day order. A point runs from the block after the close of the day before it, and one that covers no closed day is left out. */
export function toDayPoints(closedDays: ClosedDay[], days: number): DayPoint[] {
  if (closedDays.length === 0) return [];

  const last = closedDays[closedDays.length - 1].day;
  const requested = addDays(last, 1 - days);
  const first = requested > closedDays[0].day ? requested : closedDays[0].day;
  let coveredCount = closedDays.filter(({ day }) => day < first).length;

  return listShownDays(first, last).flatMap(day => {
    const dayCount = closedDays.slice(coveredCount).filter(closed => closed.day <= day).length;
    const fromHeight = coveredCount === 0 ? 0 : closedDays[coveredCount - 1].closeHeight + 1;
    coveredCount += dayCount;
    return dayCount > 0 ? [{ day, dayCount, fromHeight }] : [];
  });
}
