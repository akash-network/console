const MILLISECONDS_PER_DAY = 86_400_000;
export const MAX_POINTS = 366;

/** The days from `first` to `last` that a chart shows: counted back from the last one, which is always among them. */
export function listShownDays(first: string, last: string): string[] {
  const dayCount = (Date.parse(last) - Date.parse(first)) / MILLISECONDS_PER_DAY + 1;
  const step = Math.ceil(dayCount / MAX_POINTS);

  return Array.from({ length: Math.ceil(dayCount / step) }, (_, index) => addDays(last, -index * step)).reverse();
}

export function addDays(day: string, count: number): string {
  return toUtcDay(new Date(Date.parse(day) + count * MILLISECONDS_PER_DAY));
}

export function toUtcDay(time: Date): string {
  return time.toISOString().slice(0, 10);
}
