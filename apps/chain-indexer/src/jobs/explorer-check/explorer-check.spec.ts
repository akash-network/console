import { describe, expect, it } from "vitest";

import { diffValues } from "@src/jobs/explorer-check/explorer-check";

describe(diffValues.name, () => {
  it("finds nothing when both sides hold the same values, in any order", () => {
    const chain = new Map([
      ["uakt", "5"],
      ["uact", "7"]
    ]);

    expect(diffValues("akash1a", chain, new Map([...chain].reverse()))).toEqual([]);
  });

  it("tells a value that differs from one only the chain or only the index has", () => {
    const chain = new Map([
      ["uakt", "5"],
      ["uact", "7"]
    ]);
    const index = new Map([
      ["uakt", "6"],
      ["ibc/AB", "1"]
    ]);

    expect(diffValues("akash1a", chain, index)).toEqual([
      { subject: "akash1a", field: "uakt", chain: "5", index: "6" },
      { subject: "akash1a", field: "uact", chain: "7", index: null },
      { subject: "akash1a", field: "ibc/AB", chain: null, index: "1" }
    ]);
  });
});
