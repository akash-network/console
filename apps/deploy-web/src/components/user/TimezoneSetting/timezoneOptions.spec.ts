import { describe, expect, it } from "bun:test";

import { formatTimezoneName, listTimezoneOptions } from "./timezoneOptions";

describe(listTimezoneOptions.name, () => {
  const JULY = new Date("2026-07-01T12:00:00.000Z");
  const JANUARY = new Date("2026-01-01T12:00:00.000Z");

  it("lists UTC first, then every zone the browser knows in its order", () => {
    const options = listTimezoneOptions("Europe/Paris", JULY);

    expect(options.map(option => option.value)).toEqual([...new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])]);
  });

  it("names each zone readably and hints its offset from UTC at the given time", () => {
    const options = listTimezoneOptions("UTC", JULY);

    expect(options).toContainEqual({ value: "America/New_York", label: "America/New York", hint: "GMT-4", keywords: ["America/New York", "GMT-4"] });
    expect(options[0]).toEqual({ value: "UTC", label: "UTC", hint: "GMT+0", keywords: ["UTC", "GMT+0"] });
  });

  it("follows daylight saving time in the offset", () => {
    const options = listTimezoneOptions("UTC", JANUARY);

    expect(options.find(option => option.value === "America/New_York")?.hint).toBe("GMT-5");
  });

  it("lists the current zone right after UTC when the browser knows it under another name", () => {
    const aliasedZone = findZoneListedUnderAnotherName();
    const options = listTimezoneOptions(aliasedZone, JULY);

    expect(options.slice(0, 2).map(option => option.value)).toEqual(["UTC", aliasedZone]);
    expect(options.filter(option => option.value === aliasedZone)).toHaveLength(1);
  });

  it("lists a current zone this browser has no data for by name alone", () => {
    const options = listTimezoneOptions("Mars/Olympus_Mons", JULY);

    expect(options[1]).toEqual({ value: "Mars/Olympus_Mons", label: "Mars/Olympus Mons", hint: "", keywords: ["Mars/Olympus Mons"] });
  });
});

describe(formatTimezoneName.name, () => {
  it("spells underscores as spaces", () => {
    expect(formatTimezoneName("America/Argentina/Buenos_Aires")).toBe("America/Argentina/Buenos Aires");
  });
});

/** Engines list different names for the same zone (ICU data differs between Node, bun and each OS), so pick one this engine resolves but does not list. */
function findZoneListedUnderAnotherName(): string {
  const listed = Intl.supportedValuesOf("timeZone");
  const aliases = ["Asia/Kolkata", "Asia/Calcutta", "Europe/Kyiv", "Europe/Kiev", "Asia/Ho_Chi_Minh", "Asia/Saigon", "America/Nuuk", "America/Godthab"];
  const zone = aliases.find(name => !listed.includes(name) && isKnownZone(name));
  if (!zone) throw new Error("this engine lists every alias it knows");
  return zone;
}

function isKnownZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}
