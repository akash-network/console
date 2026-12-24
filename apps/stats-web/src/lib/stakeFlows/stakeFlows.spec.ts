import { describe, expect, it } from "vitest";

import { signedStakeChange, stakeChangeLabel, toFlowBars } from "./stakeFlows";

describe(toFlowBars.name, () => {
  it("puts the largest net flows first, whichever way they went, and folds the rest into one bar", () => {
    const bars = toFlowBars([flowOf("a", "10"), flowOf("b", "-100"), flowOf("c", "50"), flowOf("d", "-5")], 2);

    expect(bars).toEqual([
      { key: "akashvaloper1b", label: "b", operatorAddress: "akashvaloper1b", netUakt: -100, width: 1 },
      { key: "akashvaloper1c", label: "c", operatorAddress: "akashvaloper1c", netUakt: 50, width: 0.5 },
      { key: "others", label: "2 more", operatorAddress: undefined, netUakt: 5, width: 0.05 }
    ]);
  });

  it("has no bar for the rest when every validator has its own", () => {
    expect(toFlowBars([flowOf("a", "10"), flowOf("b", "4")], 2).map(({ key }) => key)).toEqual(["akashvaloper1a", "akashvaloper1b"]);
  });

  it("calls a validator without a name by its address and gives no width to flows that cancel out", () => {
    expect(toFlowBars([flowOf("a", "0", " ")], 2)).toEqual([
      { key: "akashvaloper1a", label: "akashvaloper1a", operatorAddress: "akashvaloper1a", netUakt: 0, width: 0 }
    ]);
    expect(toFlowBars([flowOf("a", "0", null)], 2)[0].label).toBe("akashvaloper1a");
  });

  function flowOf(name: string, net: string, moniker: string | null = name) {
    return { validator: { operatorAddress: `akashvaloper1${name}`, moniker, avatarUrl: null }, redelegatedIn: "0", redelegatedOut: "0", net };
  }
});

describe(signedStakeChange.name, () => {
  it.each([
    ["delegate", 7],
    ["cancel_undelegation", 7],
    ["redelegate_in", 7],
    ["undelegate", -7],
    ["redelegate_out", -7]
  ] as const)("counts a %s of 7 as %d", (type, expected) => {
    expect(signedStakeChange({ type, amount: "7" })).toBe(expected);
  });
});

describe(stakeChangeLabel.name, () => {
  it("says which way a redelegation went", () => {
    expect([stakeChangeLabel("redelegate_in"), stakeChangeLabel("redelegate_out")]).toEqual(["Redelegated from", "Redelegated to"]);
  });
});
