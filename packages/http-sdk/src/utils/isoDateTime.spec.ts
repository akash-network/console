import { describe, expect, it } from "bun:test";
import { z } from "zod";

import { isoDateTime } from "./isoDateTime";

describe(isoDateTime.name, () => {
  it.each(["2027-10-18T14:30Z", "2027-10-18T14:30:15Z", "2027-10-18T14:30:15.123Z", "2024-02-29T00:00Z", "2000-02-29T23:59:59Z", "2027-12-31T00:00Z"])(
    "accepts %s",
    value => {
      expect(isoDateTime().safeParse(value)).toEqual({ success: true, data: value });
    }
  );

  it.each([
    "2027-10-18",
    "2027-10-18T14Z",
    "2027-10-18T14:30",
    "2027-10-18T14:30:15+02:00",
    "2027-10-18 14:30Z",
    "2027-13-01T00:00Z",
    "2027-00-01T00:00Z",
    "2027-04-31T00:00Z",
    "2023-02-29T00:00Z",
    "1900-02-29T00:00Z",
    "2027-10-18T24:00Z",
    "2027-10-18T14:60Z",
    "2027-10-18T14:30:60Z",
    "x2027-10-18T14:30Z",
    "2027-10-18T14:30Zx"
  ])("refuses %s", value => {
    expect(isoDateTime().safeParse(value).success).toBe(false);
  });

  it("describes itself as a date-time string in JSON Schema", () => {
    expect(z.toJSONSchema(isoDateTime())).toMatchObject({ type: "string", format: "date-time" });
  });
});
