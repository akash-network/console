import { describe, expect, it } from "bun:test";

import { parseBalance } from "./parse-balance";

describe(parseBalance.name, () => {
  it("reads a dollar amount with thousands separators", () => {
    expect(parseBalance("$1,234.56")).toBe(1234.56);
  });

  it("reads a zero balance", () => {
    expect(parseBalance("$0.00")).toBe(0);
  });

  it("keeps the sign of a negative balance", () => {
    expect(parseBalance("-$3.50")).toBe(-3.5);
  });

  it("ignores surrounding words and whitespace", () => {
    expect(parseBalance(" Available: $42 ")).toBe(42);
  });

  it("refuses text without a number", () => {
    expect(() => parseBalance("Loading")).toThrow('Unable to parse balance from "Loading"');
  });

  it("refuses a missing text", () => {
    expect(() => parseBalance(null)).toThrow('Unable to parse balance from "null"');
  });
});
