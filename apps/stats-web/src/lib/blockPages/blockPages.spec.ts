import { describe, expect, it } from "vitest";

import { BLOCKS_PER_PAGE, newerPageBefore, olderPageBefore, parseBlockHeight } from "./blockPages";

describe(parseBlockHeight.name, () => {
  it.each([
    ["1", 1],
    [" 30074277 ", 30_074_277],
    ["30,074,277", 30_074_277]
  ])("reads %j", (text, height) => {
    expect(parseBlockHeight(text)).toBe(height);
  });

  it.each([undefined, "", "0", "-5", "1.5", "1e3", "12,34", "latest", "x12", "12x", "9007199254740993"])("finds no height in %j", text => {
    expect(parseBlockHeight(text)).toBeUndefined();
  });
});

describe(newerPageBefore.name, () => {
  it("moves up by one page", () => {
    expect(newerPageBefore(100, 1000)).toBe(100 + BLOCKS_PER_PAGE);
  });

  it("moves to a page that ends right below the newest block", () => {
    expect(newerPageBefore(100, 100 + BLOCKS_PER_PAGE)).toBe(100 + BLOCKS_PER_PAGE);
  });

  it("moves to the newest page once the next one would reach past the newest block", () => {
    expect(newerPageBefore(100, 99 + BLOCKS_PER_PAGE)).toBeUndefined();
  });

  it("moves up by one page while the newest height is unknown", () => {
    expect(newerPageBefore(100, undefined)).toBe(100 + BLOCKS_PER_PAGE);
  });
});

describe(olderPageBefore.name, () => {
  it("continues below the oldest block of a full page", () => {
    expect(olderPageBefore(blocksFrom(100))).toBe(101 - BLOCKS_PER_PAGE);
  });

  it("ends on a page that is not full", () => {
    expect(olderPageBefore(blocksFrom(100).slice(1))).toBeUndefined();
  });

  it("ends on a full page that reaches the first block", () => {
    expect(olderPageBefore(blocksFrom(BLOCKS_PER_PAGE))).toBeUndefined();
  });

  function blocksFrom(height: number) {
    return Array.from({ length: BLOCKS_PER_PAGE }, (_, index) => ({ height: height - index }));
  }
});
