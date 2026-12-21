export interface OfflineProviderIncident {
  startedAt: Date;
  lastAttemptAt: Date;
}

export interface RedialDelayBounds {
  minDelayMs: number;
  maxDelayMs: number;
}

/** Shaves up to a fifth off each delay so providers that went dark together stop being redialled in the same tick. */
const MAX_JITTER_RATIO = 0.2;

/** Waiting as long as the outage had lasted at the last attempt doubles the gap between redials, and the incident row keeps that schedule across restarts. */
export function getRedialDelayMs(incident: OfflineProviderIncident, bounds: RedialDelayBounds, random: () => number = Math.random): number {
  const outageAgeAtLastAttemptMs = incident.lastAttemptAt.getTime() - incident.startedAt.getTime();
  const backoffMs = Math.min(Math.max(outageAgeAtLastAttemptMs, bounds.minDelayMs), bounds.maxDelayMs);
  return backoffMs * (1 - MAX_JITTER_RATIO * random());
}

export function isDueForRedial(incident: OfflineProviderIncident, bounds: RedialDelayBounds, now: number, random: () => number = Math.random): boolean {
  return now - incident.lastAttemptAt.getTime() >= getRedialDelayMs(incident, bounds, random);
}
