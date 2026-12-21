import { describe, expect, it } from "vitest";

import { rankAmong } from "./year-recap-rank";

describe(rankAmong.name, () => {
  it("places the most active builder at the top position", () => {
    expect(rankAmong([5, 50, 1, 10])(50)).toBe(25);
  });

  it("places the least active builder at the bottom", () => {
    expect(rankAmong([5, 50, 1, 10])(1)).toBe(100);
  });

  it("gives builders with the same count the best position among them", () => {
    expect(rankAmong([10, 1, 50, 10, 10])(10)).toBe(40);
  });

  it.each([
    [7, 1],
    [6, 2],
    [5, 3],
    [4, 4],
    [3, 5],
    [2, 6],
    [1, 7]
  ])("places a count of %s at position %s of seven", (deployments, position) => {
    expect(rankAmong([1, 2, 3, 4, 5, 6, 7])(deployments)).toBeCloseTo((position / 7) * 100);
  });

  it("leaves the counts it was given in their order", () => {
    const counts = [5, 50, 1];

    rankAmong(counts);

    expect(counts).toEqual([5, 50, 1]);
  });
});
