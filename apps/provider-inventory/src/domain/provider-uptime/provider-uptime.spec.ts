import { describe, expect, it } from "vitest";

import type { IncidentInterval } from "./provider-uptime";
import { buildUptimeTimeline, calculateUptime, getUptimeHistoryStart, LONGEST_UPTIME_WINDOW_DAYS, UPTIME_TIMELINE_STEP_MS } from "./provider-uptime";

const NOW = new Date("2026-01-31T00:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const LONG_TRACKED = new Date("2025-06-01T00:00:00.000Z");

describe(calculateUptime.name, () => {
  it("reports full uptime for a provider without incidents", () => {
    expect(calculateUptime({ trackedSince: LONG_TRACKED, incidents: [] }, NOW)).toEqual({ uptime1d: 1, uptime7d: 1, uptime30d: 1 });
  });

  it("divides offline time inside each window by the window length", () => {
    const incidents = [closed(hoursAgo(3), hoursAgo(1))];

    const uptime = calculateUptime({ trackedSince: LONG_TRACKED, incidents }, NOW);

    expect(uptime.uptime1d).toBeCloseTo(1 - 2 / 24, 10);
    expect(uptime.uptime7d).toBeCloseTo(1 - 2 / (7 * 24), 10);
    expect(uptime.uptime30d).toBeCloseTo(1 - 2 / (30 * 24), 10);
  });

  it("adds up every incident overlapping a window", () => {
    const incidents = [closed(hoursAgo(10), hoursAgo(9)), closed(hoursAgo(5), hoursAgo(4)), closed(daysAgo(3), daysAgo(2))];

    const uptime = calculateUptime({ trackedSince: LONG_TRACKED, incidents }, NOW);

    expect(uptime.uptime1d).toBeCloseTo(1 - 2 / 24, 10);
    expect(uptime.uptime7d).toBeCloseTo(1 - 26 / (7 * 24), 10);
  });

  it("counts an open incident as offline until now", () => {
    const incidents = [open(hoursAgo(6))];

    const uptime = calculateUptime({ trackedSince: LONG_TRACKED, incidents }, NOW);

    expect(uptime.uptime1d).toBeCloseTo(0.75, 10);
  });

  it("counts only the part of an incident that falls inside the window", () => {
    const incidents = [closed(hoursAgo(30), hoursAgo(18))];

    const uptime = calculateUptime({ trackedSince: LONG_TRACKED, incidents }, NOW);

    expect(uptime.uptime1d).toBeCloseTo(1 - 6 / 24, 10);
    expect(uptime.uptime7d).toBeCloseTo(1 - 12 / (7 * 24), 10);
  });

  it("ignores incidents that ended before the window", () => {
    const incidents = [closed(daysAgo(10), daysAgo(8))];

    const uptime = calculateUptime({ trackedSince: LONG_TRACKED, incidents }, NOW);

    expect(uptime.uptime1d).toBe(1);
    expect(uptime.uptime7d).toBe(1);
    expect(uptime.uptime30d).toBeCloseTo(1 - 2 / 30, 10);
  });

  it("reports zero uptime for a provider offline through every window", () => {
    expect(calculateUptime({ trackedSince: LONG_TRACKED, incidents: [open(daysAgo(45))] }, NOW)).toEqual({ uptime1d: 0, uptime7d: 0, uptime30d: 0 });
  });

  it("never reports a negative uptime when incidents overlap each other", () => {
    const incidents = [open(hoursAgo(20)), closed(hoursAgo(20), hoursAgo(1))];

    expect(calculateUptime({ trackedSince: LONG_TRACKED, incidents }, NOW).uptime1d).toBe(0);
  });

  it("starts each window when the provider started being tracked if that is more recent", () => {
    const trackedSince = daysAgo(2);
    const incidents = [closed(hoursAgo(12), hoursAgo(6))];

    const uptime = calculateUptime({ trackedSince, incidents }, NOW);

    expect(uptime.uptime1d).toBeCloseTo(1 - 6 / 24, 10);
    expect(uptime.uptime7d).toBeCloseTo(1 - 6 / 48, 10);
    expect(uptime.uptime30d).toBeCloseTo(1 - 6 / 48, 10);
  });

  it("leaves out incident time from before the provider started being tracked", () => {
    const trackedSince = hoursAgo(4);
    const incidents = [closed(hoursAgo(10), hoursAgo(2))];

    expect(calculateUptime({ trackedSince, incidents }, NOW).uptime1d).toBeCloseTo(0.5, 10);
  });

  it("reports zero uptime for a provider offline ever since it started being tracked", () => {
    const trackedSince = hoursAgo(1);

    expect(calculateUptime({ trackedSince, incidents: [open(trackedSince)] }, NOW)).toEqual({ uptime1d: 0, uptime7d: 0, uptime30d: 0 });
  });

  it("reports no uptime for a provider not tracked for any time yet", () => {
    expect(calculateUptime({ trackedSince: NOW, incidents: [] }, NOW)).toEqual({ uptime1d: null, uptime7d: null, uptime30d: null });
  });
});

describe(buildUptimeTimeline.name, () => {
  it("synthesizes one point every 15 minutes over the last 24 hours, ending now", () => {
    const timeline = buildUptimeTimeline({ trackedSince: LONG_TRACKED, incidents: [] }, NOW);

    expect(timeline).toHaveLength(96);
    expect(timeline[0].checkDate).toEqual(new Date(NOW.getTime() - DAY_MS + UPTIME_TIMELINE_STEP_MS));
    expect(timeline.at(-1)?.checkDate).toEqual(NOW);
    expect(timeline.every(point => point.isOnline)).toBe(true);
  });

  it("spaces consecutive points exactly one step apart so each renders as its own check", () => {
    const timeline = buildUptimeTimeline({ trackedSince: LONG_TRACKED, incidents: [] }, NOW);

    const gaps = timeline.slice(1).map((point, index) => point.checkDate.getTime() - timeline[index].checkDate.getTime());
    expect(new Set(gaps)).toEqual(new Set([UPTIME_TIMELINE_STEP_MS]));
  });

  it("marks the steps an incident covers as offline", () => {
    const incidents = [closed(hoursAgo(2), hoursAgo(1))];

    const timeline = buildUptimeTimeline({ trackedSince: LONG_TRACKED, incidents }, NOW);

    expect(offlineCheckDates(timeline)).toEqual([minutesAgo(105), minutesAgo(90), minutesAgo(75), minutesAgo(60)]);
  });

  it("marks a step offline when the provider was unreachable for only part of it", () => {
    const incidents = [closed(minutesAgo(40), minutesAgo(35))];

    const timeline = buildUptimeTimeline({ trackedSince: LONG_TRACKED, incidents }, NOW);

    expect(offlineCheckDates(timeline)).toEqual([minutesAgo(30)]);
  });

  it("keeps a step online when an incident ends exactly as the step starts", () => {
    const incidents = [closed(minutesAgo(50), minutesAgo(45))];

    const timeline = buildUptimeTimeline({ trackedSince: LONG_TRACKED, incidents }, NOW);

    expect(offlineCheckDates(timeline)).toEqual([minutesAgo(45)]);
  });

  it("keeps a step online when an incident starts exactly at its check", () => {
    const incidents = [closed(minutesAgo(15), minutesAgo(10))];

    const timeline = buildUptimeTimeline({ trackedSince: LONG_TRACKED, incidents }, NOW);

    expect(offlineCheckDates(timeline)).toEqual([NOW]);
  });

  it("marks every step since an open incident started as offline", () => {
    const incidents = [open(minutesAgo(50))];

    const timeline = buildUptimeTimeline({ trackedSince: LONG_TRACKED, incidents }, NOW);

    expect(offlineCheckDates(timeline)).toEqual([minutesAgo(45), minutesAgo(30), minutesAgo(15), NOW]);
  });

  it("leaves out steps that end before the provider started being tracked", () => {
    const trackedSince = minutesAgo(40);

    const timeline = buildUptimeTimeline({ trackedSince, incidents: [] }, NOW);

    expect(timeline.map(point => point.checkDate)).toEqual([minutesAgo(30), minutesAgo(15), NOW]);
  });

  it("ignores incident time from before tracking in the first tracked step", () => {
    const trackedSince = minutesAgo(40);
    const incidents = [closed(minutesAgo(50), trackedSince)];

    const timeline = buildUptimeTimeline({ trackedSince, incidents }, NOW);

    expect(offlineCheckDates(timeline)).toEqual([]);
  });

  it("returns no points for a provider not tracked for any time yet", () => {
    expect(buildUptimeTimeline({ trackedSince: NOW, incidents: [] }, NOW)).toEqual([]);
  });
});

describe(getUptimeHistoryStart.name, () => {
  it("goes back as far as the longest uptime window", () => {
    expect(getUptimeHistoryStart(NOW)).toEqual(daysAgo(LONGEST_UPTIME_WINDOW_DAYS));
    expect(LONGEST_UPTIME_WINDOW_DAYS).toBe(30);
  });
});

function offlineCheckDates(timeline: { checkDate: Date; isOnline: boolean }[]): Date[] {
  return timeline.filter(point => !point.isOnline).map(point => point.checkDate);
}

function closed(startedAt: Date, endedAt: Date): IncidentInterval {
  return { startedAt, endedAt };
}

function open(startedAt: Date): IncidentInterval {
  return { startedAt, endedAt: null };
}

function minutesAgo(minutes: number): Date {
  return new Date(NOW.getTime() - minutes * 60 * 1000);
}

function hoursAgo(hours: number): Date {
  return new Date(NOW.getTime() - hours * HOUR_MS);
}

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}
