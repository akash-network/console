import { describe, expect, it } from "bun:test";

import { cacheKeyPatternToRegExp } from "./cache-key-pattern";

describe(cacheKeyPatternToRegExp.name, () => {
  it("matches every wildcard in a pattern with several of them", () => {
    const matcher = cacheKeyPatternToRegExp("providers:*:status:*:v*");

    expect(matcher.test("providers:akash1abc:status:online:v2")).toBe(true);
    expect(matcher.test("providers::status::v")).toBe(true);
    expect(matcher.test("providers:akash1abc:status:online")).toBe(false);
    expect(matcher.test("providers:akash1abc:version:online:v2")).toBe(false);
  });

  it("matches keys by prefix for a trailing wildcard", () => {
    const matcher = cacheKeyPatternToRegExp("blocks*");

    expect(matcher.test("blocks:latest")).toBe(true);
    expect(matcher.test("latest:blocks")).toBe(false);
  });

  it("matches keys by suffix for a leading wildcard", () => {
    const matcher = cacheKeyPatternToRegExp("*:latest");

    expect(matcher.test("blocks:latest")).toBe(true);
    expect(matcher.test("blocks:latest:height")).toBe(false);
  });

  it("treats regex special characters as literals", () => {
    const matcher = cacheKeyPatternToRegExp("price(uakt).$?*[1]+{2}|^\\");

    expect(matcher.test("price(uakt).$?:any[1]+{2}|^\\")).toBe(true);
    expect(matcher.test("priceXuaktY.$?:any[1]+{2}|^\\")).toBe(false);
    expect(matcher.test("price(uakt)x$?:any[1]+{2}|^\\")).toBe(false);
  });

  it("matches only the exact key when the pattern has no wildcard", () => {
    const matcher = cacheKeyPatternToRegExp("network:stats");

    expect(matcher.test("network:stats")).toBe(true);
    expect(matcher.test("network:stats:v2")).toBe(false);
  });
});
