import { describe, expect, it } from "vitest";

import { WindowDateSchema, WindowTimeSchema } from "@src/http-schemas/window-time.schema";

describe("WindowTimeSchema", () => {
  it.each([
    ["the first instant of 1970", "1970-01-01T00:00:00Z"],
    ["the last instant before 9999-12-31", "9999-12-30T23:59:59.999Z"],
    ["an offset that brings a late local time back before 9999-12-31", "9999-12-31T01:00:00+02:00"],
    ["an offset that brings an early local time forward into 1970", "1969-12-31T23:30:00-01:00"]
  ])("accepts %s", (_case, value) => {
    expect(WindowTimeSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    ["year zero", "0000-01-01T00:00:00Z"],
    ["the last instant of 1969", "1969-12-31T23:59:59.999Z"],
    ["an offset that pushes 1970 local time back into 1969", "1970-01-01T00:30:00+01:00"],
    ["9999-12-31 itself", "9999-12-31T00:00:00Z"],
    ["an offset that pushes a local time past 9999-12-31", "9999-12-30T23:00:00-05:00"],
    ["a value that is not a time", "yesterday"]
  ])("rejects %s", (_case, value) => {
    expect(WindowTimeSchema.safeParse(value).success).toBe(false);
  });

  it("names the representable range when it rejects a time", () => {
    const result = WindowTimeSchema.safeParse("0000-01-01T00:00:00Z");

    expect(result.error?.issues[0].message).toBe("Must be at or after 1970-01-01T00:00:00Z and before 9999-12-31T00:00:00Z");
  });
});

describe("WindowDateSchema", () => {
  it.each(["1970-01-01", "9999-12-30"])("accepts %s", value => {
    expect(WindowDateSchema.safeParse(value).success).toBe(true);
  });

  it.each(["0000-01-01", "1969-12-31", "9999-12-31", "2026-12-01T00:00:00Z"])("rejects %s", value => {
    expect(WindowDateSchema.safeParse(value).success).toBe(false);
  });

  it("names the representable range when it rejects a date", () => {
    const result = WindowDateSchema.safeParse("0000-01-01");

    expect(result.error?.issues[0].message).toBe("Must be at or after 1970-01-01T00:00:00Z and before 9999-12-31T00:00:00Z");
  });
});
