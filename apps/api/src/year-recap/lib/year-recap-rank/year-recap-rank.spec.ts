import { describe, expect, it } from "vitest";

import { topPercentOf } from "./year-recap-rank";

describe(topPercentOf.name, () => {
  it("places the most active builder at the top position", () => {
    expect(topPercentOf([50, 10, 5, 1], 50)).toBe(25);
  });

  it("places the least active builder at the bottom", () => {
    expect(topPercentOf([50, 10, 5, 1], 1)).toBe(100);
  });

  it("gives builders with the same count the best position among them", () => {
    expect(topPercentOf([50, 10, 10, 10, 1], 10)).toBe(40);
  });
});
