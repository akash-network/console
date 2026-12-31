import { fromBech32 } from "@cosmjs/encoding";
import { describe, expect, it } from "vitest";

import { listIbcEscrowNames, listModuleNames } from "@src/services/address-names/derived-addresses";
import { PUBLISHED_ADDRESSES } from "@src/services/address-names/published-addresses";

describe("PUBLISHED_ADDRESSES", () => {
  it("holds valid akash addresses, each named once", () => {
    const addresses = [...PUBLISHED_ADDRESSES, ...listModuleNames(), ...listIbcEscrowNames()].map(({ address }) => address);

    expect(new Set(addresses).size).toBe(addresses.length);
    expect(PUBLISHED_ADDRESSES.map(({ address }) => fromBech32(address).prefix)).toEqual(PUBLISHED_ADDRESSES.map(() => "akash"));
  });

  it("points to a public page for every entry and to no other explorer", () => {
    for (const { source } of PUBLISHED_ADDRESSES) {
      expect(source).toMatch(/^https:\/\/github\.com\/(DefiLlama|akash-network)\//);
    }
  });
});
