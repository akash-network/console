const DAY_MS = 86_400_000;
const FIRST_DAY = "1970-01-01";
/** The API's window has to end before the last day of the year 9999, and it ends on the day after the one asked for. */
const LAST_DAY = "9999-12-29";

export interface DayWindow {
  /** The first and last day to show, as a date input gives them. */
  firstDay?: string;
  lastDay?: string;
}

/** Whether the API can take the day; a date input passes through years such as 0002 while someone types one. */
export function isUsableDay(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= FIRST_DAY && day <= LAST_DAY && !Number.isNaN(Date.parse(day));
}

/** The API's window ends before its last instant, so the last day runs up to the next midnight. */
export function toTimeWindow({ firstDay, lastDay }: DayWindow) {
  return {
    from: firstDay && new Date(firstDay).toISOString(),
    to: lastDay && new Date(Date.parse(lastDay) + DAY_MS).toISOString()
  };
}
