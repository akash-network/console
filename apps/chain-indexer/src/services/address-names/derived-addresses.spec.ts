import { describe, expect, it } from "vitest";

import { deriveIbcEscrowAddress, listIbcEscrowNames, listModuleNames } from "@src/services/address-names/derived-addresses";

describe(listModuleNames.name, () => {
  it("names the accounts that hold AKT on mainnet by the module that owns them", () => {
    const nameByAddress = new Map(listModuleNames().map(({ address, name }) => [address, name]));

    expect(nameByAddress.get("akash1fl48vsnmsdzcv85q5d2q4z5ajdha8yu3cqygqd")).toBe("Staked AKT pool");
    expect(nameByAddress.get("akash1r9ut4ukp207nhumr8uaykyh6v7p9qlwxmcf48p")).toBe("AKT migration to Solana");
    expect(nameByAddress.get("akash1klpwzlvfnw7j8gtdd0cuu9vaw9ermsmd37sg55")).toBe("Burn-mint equilibrium vault");
  });
});

describe(deriveIbcEscrowAddress.name, () => {
  it("gives the account mainnet keeps a channel's tokens in", () => {
    expect(deriveIbcEscrowAddress("channel-9")).toBe("akash1wsxce0ls59rtj70fwcrxmtmmv32vpgmgqhpp6x");
  });
});

describe(listIbcEscrowNames.name, () => {
  it("names an escrow account after its channel, for more channels than the chain has opened", () => {
    const names = listIbcEscrowNames();

    expect(names).toHaveLength(1_000);
    expect(names[0]).toEqual({ address: deriveIbcEscrowAddress("channel-0"), name: "IBC escrow, channel-0" });
    expect(names[999].name).toBe("IBC escrow, channel-999");
  });
});
