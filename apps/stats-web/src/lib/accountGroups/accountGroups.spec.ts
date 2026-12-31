import { describe, expect, it } from "vitest";

import { toGroupLabels } from "./accountGroups";

describe(toGroupLabels.name, () => {
  it("names each group by the AKT from its own minimum up to the next one's", () => {
    expect(toGroupLabels(["0", "1000000", "100000000", "10000000000", "1000000000000"])).toEqual([
      "Less than 1 AKT",
      "1 to 100 AKT",
      "100 to 10K AKT",
      "10K to 1M AKT",
      "1M AKT or more"
    ]);
  });
});
