import { describe, expect, it } from "vitest";

import { GraceMinutesSchema } from "./grace-minutes.schema";

describe("GraceMinutesSchema", () => {
  it("defaults to no grace when absent or empty", () => {
    expect(GraceMinutesSchema.parse(undefined)).toBe(0);
    expect(GraceMinutesSchema.parse("")).toBe(0);
  });

  it("reads a number of minutes from the query string", () => {
    expect(GraceMinutesSchema.parse("180")).toBe(180);
  });

  it("accepts zero up to a day and rejects anything outside", () => {
    expect(GraceMinutesSchema.safeParse("0").success).toBe(true);
    expect(GraceMinutesSchema.safeParse("1440").success).toBe(true);
    expect(GraceMinutesSchema.safeParse("1441").success).toBe(false);
    expect(GraceMinutesSchema.safeParse("-1").success).toBe(false);
  });

  it("rejects a fractional or non-numeric value", () => {
    expect(GraceMinutesSchema.safeParse("1.5").success).toBe(false);
    expect(GraceMinutesSchema.safeParse("soon").success).toBe(false);
  });
});
