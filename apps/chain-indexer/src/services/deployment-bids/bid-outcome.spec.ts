import { describe, expect, it } from "vitest";

import { toBidOutcome } from "@src/services/deployment-bids/bid-outcome";

describe(toBidOutcome.name, () => {
  it("calls an accepted bid or one that became a lease won, whatever its state now", () => {
    expect(toBidOutcome("active", false)).toBe("won");
    expect(toBidOutcome("active", true)).toBe("won");
    expect(toBidOutcome("closed", true)).toBe("won");
  });

  it("calls an open bid without a lease open and a closed one lost", () => {
    expect(toBidOutcome("open", false)).toBe("open");
    expect(toBidOutcome("closed", false)).toBe("lost");
  });
});
