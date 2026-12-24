import type { ActiveAccounts } from "@src/http-schemas/active-accounts.schema";
import { addDays, listShownDays } from "@src/lib/shown-days/shown-days";

type ActiveAccountCount = ActiveAccounts["points"][number];

/** `counts` are in day order. A day on which the chain made no block has no count and gives no point. */
export function toActiveAccountPoints(counts: ActiveAccountCount[], days: number): ActiveAccountCount[] {
  if (counts.length === 0) return [];

  const last = counts[counts.length - 1].day;
  const requested = addDays(last, 1 - days);
  const first = requested > counts[0].day ? requested : counts[0].day;
  const countByDay = new Map(counts.map(count => [count.day, count]));
  let previousDay = addDays(first, -1);

  return listShownDays(first, last).flatMap(day => {
    const count = countByDay.get(day);
    if (!count) return [];

    const sincePrevious = counts.filter(other => other.day > previousDay && other.day <= day);
    previousDay = day;
    return [{ ...count, firstSeen: sincePrevious.reduce((sum, { firstSeen }) => sum + firstSeen, 0) }];
  });
}
