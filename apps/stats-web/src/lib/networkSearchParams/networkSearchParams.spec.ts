import { describe, expect, it } from "bun:test";

import { createNetworkSearchParamsSchema } from "./networkSearchParams";

describe(createNetworkSearchParamsSchema.name, () => {
  it("falls back to the default network when the url names none", () => {
    const schema = createNetworkSearchParamsSchema("sandbox");

    expect(schema.parse({})).toEqual({ network: "sandbox" });
  });

  it("keeps the network the url names", () => {
    const schema = createNetworkSearchParamsSchema("mainnet");

    expect(schema.parse({ network: "testnet" })).toEqual({ network: "testnet" });
  });

  it("falls back to the default network when the url names one the app does not serve", () => {
    const schema = createNetworkSearchParamsSchema("sandbox");

    expect(schema.parse({ network: "623452506" })).toEqual({ network: "sandbox" });
  });

  it("falls back to the default network when the url repeats the network param", () => {
    const schema = createNetworkSearchParamsSchema("mainnet");

    expect(schema.parse({ network: ["testnet", "sandbox"] })).toEqual({ network: "mainnet" });
  });
});
