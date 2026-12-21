import { describe, expect, it } from "vitest";

import { getRedialDelayMs, isDueForRedial } from "./offline-provider-redial";

const ONE_MINUTE = 60_000;
const BOUNDS = { minDelayMs: ONE_MINUTE, maxDelayMs: 120 * ONE_MINUTE };
const NO_JITTER = () => 0;
const FULL_JITTER = () => 1;

describe(getRedialDelayMs.name, () => {
  it("waits as long as the outage had lasted at the last attempt", () => {
    const incident = { startedAt: new Date(0), lastAttemptAt: new Date(20 * ONE_MINUTE) };

    expect(getRedialDelayMs(incident, BOUNDS, NO_JITTER)).toBe(20 * ONE_MINUTE);
  });

  it("doubles the outage age at each redial", () => {
    const firstRedialAt = 20 * ONE_MINUTE;
    const secondRedialAt = firstRedialAt + getRedialDelayMs({ startedAt: new Date(0), lastAttemptAt: new Date(firstRedialAt) }, BOUNDS, NO_JITTER);

    expect(secondRedialAt).toBe(2 * firstRedialAt);
  });

  it("waits the minimum delay right after the incident opened", () => {
    const incident = { startedAt: new Date(0), lastAttemptAt: new Date(0) };

    expect(getRedialDelayMs(incident, BOUNDS, NO_JITTER)).toBe(ONE_MINUTE);
  });

  it("caps the delay at the maximum for a long outage", () => {
    const incident = { startedAt: new Date(0), lastAttemptAt: new Date(3 * 24 * 60 * ONE_MINUTE) };

    expect(getRedialDelayMs(incident, BOUNDS, NO_JITTER)).toBe(120 * ONE_MINUTE);
  });

  it("shaves up to a fifth off the delay as jitter", () => {
    const incident = { startedAt: new Date(0), lastAttemptAt: new Date(100 * ONE_MINUTE) };

    expect(getRedialDelayMs(incident, BOUNDS, FULL_JITTER)).toBe(80 * ONE_MINUTE);
    expect(getRedialDelayMs(incident, BOUNDS, () => 0.5)).toBe(90 * ONE_MINUTE);
  });

  it("never exceeds the maximum delay", () => {
    const incident = { startedAt: new Date(0), lastAttemptAt: new Date(3 * 24 * 60 * ONE_MINUTE) };

    expect(getRedialDelayMs(incident, BOUNDS)).toBeLessThanOrEqual(BOUNDS.maxDelayMs);
    expect(getRedialDelayMs(incident, BOUNDS)).toBeGreaterThanOrEqual(BOUNDS.maxDelayMs * 0.8);
  });
});

describe(isDueForRedial.name, () => {
  const incident = { startedAt: new Date(0), lastAttemptAt: new Date(30 * ONE_MINUTE) };

  it("returns false before the delay since the last attempt has passed", () => {
    expect(isDueForRedial(incident, BOUNDS, 60 * ONE_MINUTE - 1, NO_JITTER)).toBe(false);
  });

  it("returns true once the delay since the last attempt has passed", () => {
    expect(isDueForRedial(incident, BOUNDS, 60 * ONE_MINUTE, NO_JITTER)).toBe(true);
  });

  it("returns true earlier when jitter shortens the delay", () => {
    expect(isDueForRedial(incident, BOUNDS, 54 * ONE_MINUTE, FULL_JITTER)).toBe(true);
  });
});
