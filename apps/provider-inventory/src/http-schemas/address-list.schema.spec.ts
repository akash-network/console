import { describe, expect, it } from "vitest";

import { CommaSeparatedAddressesSchema } from "./address-list.schema";

describe("CommaSeparatedAddressesSchema", () => {
  it("splits a comma-separated list into trimmed addresses", () => {
    expect(CommaSeparatedAddressesSchema.parse("akash1a, akash1b ,akash1c")).toEqual(["akash1a", "akash1b", "akash1c"]);
  });

  it("ignores empty entries", () => {
    expect(CommaSeparatedAddressesSchema.parse("akash1a,,akash1b,")).toEqual(["akash1a", "akash1b"]);
  });

  it("rejects a list without any address", () => {
    expect(CommaSeparatedAddressesSchema.safeParse(" , ").success).toBe(false);
  });

  it("accepts up to 200 addresses and rejects more", () => {
    const addresses = (count: number) => Array.from({ length: count }, (_, index) => `akash1provider${index}`).join(",");

    expect(CommaSeparatedAddressesSchema.safeParse(addresses(200)).success).toBe(true);
    expect(CommaSeparatedAddressesSchema.safeParse(addresses(201)).success).toBe(false);
  });

  it("rejects an address carrying a control character", () => {
    expect(CommaSeparatedAddressesSchema.safeParse("akash1a,akash1\u0000b").success).toBe(false);
    expect(CommaSeparatedAddressesSchema.safeParse("akash1\u007fb").success).toBe(false);
  });

  it("accepts an address of 128 characters and rejects a longer one", () => {
    expect(CommaSeparatedAddressesSchema.safeParse("a".repeat(128)).success).toBe(true);
    expect(CommaSeparatedAddressesSchema.safeParse("a".repeat(129)).success).toBe(false);
  });
});
