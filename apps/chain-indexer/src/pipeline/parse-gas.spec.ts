import { describe, expect, it } from "vitest";

import { parseGas } from "@src/pipeline/parse-gas";

describe(parseGas.name, () => {
  it("reads an amount, and a missing one as zero", () => {
    expect(parseGas("90")).toBe(90);
    expect(parseGas(undefined)).toBe(0);
  });

  it("keeps an absurd amount within what a number holds exactly", () => {
    expect(parseGas("18446744073709551615")).toBe(Number.MAX_SAFE_INTEGER);
  });
});
