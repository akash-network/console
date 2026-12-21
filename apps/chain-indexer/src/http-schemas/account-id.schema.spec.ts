import { describe, expect, it } from "vitest";

import { cursorPartsFitBigint } from "@src/http-schemas/account-id.schema";

describe(cursorPartsFitBigint.name, () => {
  it("accepts parts up to the largest bigint", () => {
    expect(cursorPartsFitBigint("9223372036854775807-0-9223372036854775807", [0, 2])).toBe(true);
  });

  it("refuses a checked part one past the largest bigint", () => {
    expect(cursorPartsFitBigint("1-0-9223372036854775808", [0, 2])).toBe(false);
    expect(cursorPartsFitBigint("9223372036854775808-0-1", [0, 2])).toBe(false);
  });

  it("refuses a cursor missing a checked part or holding a non-digit one", () => {
    expect(cursorPartsFitBigint("120", [0, 1])).toBe(false);
    expect(cursorPartsFitBigint("120-4x", [0, 1])).toBe(false);
    expect(cursorPartsFitBigint("x1-0", [0, 1])).toBe(false);
  });

  it("ignores parts it was not asked to check", () => {
    expect(cursorPartsFitBigint("1-9223372036854775808-1", [0, 2])).toBe(true);
  });
});
