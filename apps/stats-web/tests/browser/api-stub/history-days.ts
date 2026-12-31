const MAX_DAYS = 40;

/** The days up to Dec 22, 2026 that a history request asks for, oldest first. */
export function historyDays(searchParams: URLSearchParams) {
  const count = Math.min(Number(searchParams.get("days")), MAX_DAYS);

  return Array.from({ length: count }, (_, index) => ({
    day: new Date(Date.UTC(2026, 11, 22 - count + 1 + index)).toISOString().slice(0, 10),
    daysAgo: count - 1 - index
  }));
}
