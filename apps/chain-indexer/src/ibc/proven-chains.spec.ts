import { describe, expect, it } from "vitest";

import { provenChainName } from "@src/ibc/proven-chains";

describe(provenChainName.name, () => {
  it("names a chain by the client that follows it", () => {
    expect(provenChainName("07-tendermint-18", "osmosis-1")).toBe("Osmosis");
    expect(provenChainName("07-tendermint-91", "kava_2222-10")).toBe("Kava");
  });

  it("does not name another client that claims the same chain id", () => {
    expect(provenChainName("07-tendermint-999", "osmosis-1")).toBeNull();
  });

  it("does not name a client of another network that has the same number", () => {
    expect(provenChainName("07-tendermint-18", "osmo-test-5")).toBeNull();
    expect(provenChainName("07-tendermint-18", null)).toBeNull();
  });
});
