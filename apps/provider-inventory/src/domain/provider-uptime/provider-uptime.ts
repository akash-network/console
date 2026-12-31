const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 24 * 60 * MS_PER_MINUTE;

export const UPTIME_WINDOW_DAYS = { uptime1d: 1, uptime7d: 7, uptime30d: 30 } as const;

export const LONGEST_UPTIME_WINDOW_DAYS = Math.max(...Object.values(UPTIME_WINDOW_DAYS));

/** Matches the legacy indexer's check cadence for a healthy provider, which deploy-web groups into one bar per check. */
export const UPTIME_TIMELINE_STEP_MS = 15 * MS_PER_MINUTE;

const UPTIME_TIMELINE_POINT_COUNT = MS_PER_DAY / UPTIME_TIMELINE_STEP_MS;

export interface IncidentInterval {
  startedAt: Date;
  endedAt: Date | null;
}

export interface IncidentHistory {
  trackedSince: Date;
  incidents: IncidentInterval[];
}

export type ProviderUptime = Record<keyof typeof UPTIME_WINDOW_DAYS, number | null>;

export interface UptimeCheckPoint {
  checkDate: Date;
  isOnline: boolean;
}

export function getUptimeHistoryStart(now: Date): Date {
  return new Date(now.getTime() - LONGEST_UPTIME_WINDOW_DAYS * MS_PER_DAY);
}

export function calculateUptime(history: IncidentHistory, now: Date): ProviderUptime {
  return {
    uptime1d: calculateWindowUptime(history, now, UPTIME_WINDOW_DAYS.uptime1d),
    uptime7d: calculateWindowUptime(history, now, UPTIME_WINDOW_DAYS.uptime7d),
    uptime30d: calculateWindowUptime(history, now, UPTIME_WINDOW_DAYS.uptime30d)
  };
}

export function buildUptimeTimeline(history: IncidentHistory, now: Date): UptimeCheckPoint[] {
  const points: UptimeCheckPoint[] = [];

  for (let stepsBeforeNow = UPTIME_TIMELINE_POINT_COUNT - 1; stepsBeforeNow >= 0; stepsBeforeNow--) {
    const checkDate = new Date(now.getTime() - stepsBeforeNow * UPTIME_TIMELINE_STEP_MS);
    if (checkDate <= history.trackedSince) continue;

    const stepStart = latest(new Date(checkDate.getTime() - UPTIME_TIMELINE_STEP_MS), history.trackedSince);
    points.push({ checkDate, isOnline: !hasOfflineTime(history.incidents, stepStart, checkDate, now) });
  }

  return points;
}

function calculateWindowUptime(history: IncidentHistory, now: Date, windowDays: number): number | null {
  const windowStart = latest(new Date(now.getTime() - windowDays * MS_PER_DAY), history.trackedSince);
  const trackedMs = now.getTime() - windowStart.getTime();
  if (trackedMs <= 0) return null;

  const offlineMs = sumOfflineMs(history.incidents, windowStart, now, now);
  return Math.max(0, 1 - offlineMs / trackedMs);
}

function sumOfflineMs(incidents: IncidentInterval[], from: Date, to: Date, now: Date): number {
  return incidents.reduce((total, incident) => total + overlapMs(incident, from, to, now), 0);
}

function hasOfflineTime(incidents: IncidentInterval[], from: Date, to: Date, now: Date): boolean {
  return incidents.some(incident => overlapMs(incident, from, to, now) > 0);
}

function overlapMs(incident: IncidentInterval, from: Date, to: Date, now: Date): number {
  const start = latest(incident.startedAt, from);
  const end = earliest(incident.endedAt ?? now, to);
  return Math.max(0, end.getTime() - start.getTime());
}

function latest(a: Date, b: Date): Date {
  return a > b ? a : b;
}

function earliest(a: Date, b: Date): Date {
  return a < b ? a : b;
}
