import { describe, expect, it } from "vitest";

import { toChainStatCards } from "./chainStatsSummary";

describe(toChainStatCards.name, () => {
  it("sums up the network in readable units", () => {
    expect(setup()).toEqual({
      "AKT price": "$0.35",
      "Market cap": "$105.39M",
      "Block height": "30,074,277",
      "Block time": "5.9s",
      "Total transactions": "46.89M",
      "Staking APR": "4.9%",
      Inflation: "4.0%",
      Bonded: "73.44M AKT · 24.4%",
      "Community pool": "5.21M AKT"
    });
  });

  it("shows no value for anything that has not loaded", () => {
    const values = Object.values(setup({ chainStats: undefined, aktPrice: 0, blockTimeSeconds: undefined }));

    expect(values).toHaveLength(9);
    expect(new Set(values)).toEqual(new Set(["—"]));
  });

  it("shows no price or market cap while the price is unknown", () => {
    expect(setup({ aktPrice: 0 })).toMatchObject({ "AKT price": "—", "Market cap": "—", "Block height": "30,074,277" });
  });

  it("shows no staking APR when the network does not report one", () => {
    expect(setup({ chainStats: { ...CHAIN_STATS, stakingAPR: undefined } })).toMatchObject({ "Staking APR": "—", Inflation: "4.0%" });
  });

  const CHAIN_STATS = {
    bondedTokens: 73_437_388_261_113,
    totalSupply: 301_120_735_419_553,
    communityPool: 5_214_154_106_427,
    inflation: 0.04,
    stakingAPR: 0.0492,
    height: 30_074_277,
    transactionCount: 46_894_994
  };

  function setup(input?: Partial<Parameters<typeof toChainStatCards>[0]>) {
    const cards = toChainStatCards({ chainStats: CHAIN_STATS, aktPrice: 0.35, blockTimeSeconds: 5.94, ...input });

    return Object.fromEntries(cards.map(({ label, value }) => [label, value]));
  }
});
