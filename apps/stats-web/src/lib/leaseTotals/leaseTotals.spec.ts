import { describe, expect, it } from "vitest";

import { toMonthlyCoin } from "./leaseTotals";

import type { LeaseTotal } from "@/services/explorer-api/explorer-api.service";

describe(toMonthlyCoin.name, () => {
  it("spreads the price per block over an average month", () => {
    expect(toMonthlyCoin(totalOf({ activeLeases: 1, amountPerBlock: "100.5" }))).toEqual({ denom: "uact", amount: "43340531" });
  });

  it("has nothing to show without an active lease", () => {
    expect(toMonthlyCoin(totalOf({ activeLeases: 0 }))).toBeNull();
  });
});

function totalOf(input: Partial<LeaseTotal>): LeaseTotal {
  return { hardware: "gpu", denom: "uact", amount: "0", leases: 1, activeLeases: 0, amountPerBlock: "0", ...input };
}
