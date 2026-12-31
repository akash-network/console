import type { Token, TokenHolder, TokenList } from "@/services/explorer-api/explorer-api.service";

export const ATOM_DENOM = `ibc/${"A70A".repeat(16)}`;
export const RETURNED_AKT_DENOM = `ibc/${"AC70".repeat(16)}`;
export const UNNAMED_DENOM = `ibc/${"0FF0".repeat(16)}`;

const HOLDER_COUNT = 60;

const TOKENS: TokenList = {
  height: 30_074_277,
  time: "2026-12-22T18:16:23.000Z",
  tokens: [
    tokenOf({ denom: UNNAMED_DENOM, path: "transfer/channel-115/uterp", supply: "1234000", holders: 3 }),
    tokenOf({
      denom: ATOM_DENOM,
      path: "transfer/channel-9/transfer/channel-0/uatom",
      symbol: "ATOM",
      name: "Cosmos Hub Atom",
      decimals: 6,
      route: ["Osmosis", "Cosmos Hub"],
      supply: "5000000000",
      communityPool: "1000000",
      holders: 160,
      priceUsd: 4.2
    }),
    tokenOf({
      denom: RETURNED_AKT_DENOM,
      path: "transfer/channel-9/transfer/channel-47/transfer/channel-2/uakt",
      symbol: "AKT",
      name: "Akash Network",
      decimals: 6,
      route: ["Osmosis", "Sifchain", "Akash"],
      supply: "2000000",
      holders: 0,
      priceUsd: 0.35
    }),
    tokenOf({ denom: "ibc/GONE", path: "transfer/channel-61/uflix", symbol: "FLIX", name: "Flix", decimals: 6, route: ["OmniFlix"] }),
    tokenOf({ denom: "uact", path: "uact", symbol: "ACT", name: "Akash Compute Token", decimals: 6, supply: "289334625196", holders: 843, priceUsd: 1 }),
    tokenOf({
      denom: "uakt",
      path: "uakt",
      symbol: "AKT",
      name: "Akash Network",
      decimals: 6,
      supply: "300000000000000",
      communityPool: "5000000000000",
      holders: 1_130_042,
      priceUsd: 0.35
    })
  ]
};

export const TOKEN_RESPONSES = {
  "/explorer/v1/tokens": { data: TOKENS },
  "/explorer/v1/token-holders": listTokenHolders
};

function listTokenHolders(searchParams: URLSearchParams): { data: TokenHolder[] } {
  if (searchParams.get("denom") !== ATOM_DENOM) return { data: [] };

  return {
    data: Array.from({ length: HOLDER_COUNT }, (_, index) => ({
      address: `akash1atom${String(index + 1).padStart(34, "0")}`,
      amount: String((HOLDER_COUNT - index) * 10_000_000)
    }))
  };
}

function tokenOf(input: Partial<Token>): Token {
  return {
    denom: "uakt",
    path: null,
    symbol: null,
    name: null,
    decimals: null,
    route: [],
    supply: "0",
    communityPool: "0",
    holders: 0,
    priceUsd: null,
    ...input
  };
}
