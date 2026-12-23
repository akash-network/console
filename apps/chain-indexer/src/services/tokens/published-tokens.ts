export interface PublishedToken {
  /** The chain's own name for a token of Akash, or the channels a token came through followed by its name on the chain it is from. */
  path: string;
  symbol: string;
  name: string;
  decimals: number;
  /** The chains it came through, the one it is from last; empty for a token of Akash itself. */
  route: string[];
  coingeckoId: string | null;
}

/**
 * Every arrived token was matched on its whole path with https://github.com/cosmos/chain-registry (CC BY 4.0), channel by channel. Never add one by
 * its symbol or its chain id alone, since anyone can open a channel to a chain that calls itself by a known name.
 */
export const PUBLISHED_TOKENS: PublishedToken[] = [
  { path: "uakt", symbol: "AKT", name: "Akash Network", decimals: 6, route: [], coingeckoId: "akash-network" },
  { path: "uact", symbol: "ACT", name: "Akash Compute Token", decimals: 6, route: [], coingeckoId: null },
  arrived("transfer/channel-17/transfer/channel-141/transfer/channel-1/uakt", "AKT", "Akash Network", 6, ["Cosmos Hub", "Osmosis", "Akash"], "akash-network"),
  arrived("transfer/channel-17/transfer/channel-192/transfer/channel-2/uakt", "AKT", "Akash Network", 6, ["Cosmos Hub", "Sifchain", "Akash"], "akash-network"),
  arrived("transfer/channel-17/transfer/channel-306/transfer/channel-25/uakt", "AKT", "Akash Network", 6, ["Cosmos Hub", "OmniFlix", "Akash"], "akash-network"),
  arrived("transfer/channel-35/transfer/channel-5/transfer/channel-2/uakt", "AKT", "Akash Network", 6, ["Juno", "Sifchain", "Akash"], "akash-network"),
  arrived("transfer/channel-9/transfer/channel-0/transfer/channel-184/uakt", "AKT", "Akash Network", 6, ["Osmosis", "Cosmos Hub", "Akash"], "akash-network"),
  arrived("transfer/channel-9/transfer/channel-199/transfer/channel-25/uakt", "AKT", "Akash Network", 6, ["Osmosis", "OmniFlix", "Akash"], "akash-network"),
  arrived("transfer/channel-9/transfer/channel-259/transfer/channel-64/uakt", "AKT", "Akash Network", 6, ["Osmosis", "Kujira", "Akash"], "akash-network"),
  arrived("transfer/channel-9/transfer/channel-47/transfer/channel-2/uakt", "AKT", "Akash Network", 6, ["Osmosis", "Sifchain", "Akash"], "akash-network"),
  arrived("transfer/channel-9/transfer/channel-75/transfer/channel-447/uakt", "AKT", "Akash Network", 6, ["Osmosis", "Stargaze", "Akash"], "akash-network"),
  arrived(
    "transfer/channel-9/transfer/channel-122/transfer/channel-1/transfer/channel-184/uakt",
    "AKT",
    "Akash Network",
    6,
    ["Osmosis", "Injective", "Cosmos Hub", "Akash"],
    "akash-network"
  ),
  arrived(
    "transfer/channel-9/transfer/channel-874/transfer/channel-44/transfer/channel-0/transfer/channel-1/uakt",
    "AKT",
    "Akash Network",
    6,
    ["Osmosis", "Neutron", "Nolus", "Osmosis", "Akash"],
    "akash-network"
  ),
  arrived("transfer/channel-17/transfer/channel-623/aarch", "ARCH", "Archway", 18, ["Cosmos Hub", "Archway"], "archway"),
  arrived("transfer/channel-17/uatom", "ATOM", "Cosmos Hub Atom", 6, ["Cosmos Hub"], "cosmos"),
  arrived("transfer/channel-116/transfer/channel-0/uatom", "ATOM", "Cosmos Hub Atom", 6, ["Terra", "Cosmos Hub"], "cosmos"),
  arrived("transfer/channel-24/transfer/channel-0/uatom", "ATOM", "Cosmos Hub Atom", 6, ["Sifchain", "Cosmos Hub"], "cosmos"),
  arrived("transfer/channel-9/transfer/channel-0/uatom", "ATOM", "Cosmos Hub Atom", 6, ["Osmosis", "Cosmos Hub"], "cosmos"),
  arrived(
    "transfer/channel-9/transfer/channel-0/transfer/channel-623/transfer/channel-20/transfer/channel-5/uatom",
    "ATOM",
    "Cosmos Hub Atom",
    6,
    ["Osmosis", "Cosmos Hub", "Archway", "Agoric", "Cosmos Hub"],
    "cosmos"
  ),
  arrived(
    "transfer/channel-17/transfer/channel-326/transfer/channel-9/transfer/channel-0/transfer/channel-326/transfer/channel-9/transfer/channel-0/uatom",
    "ATOM",
    "Cosmos Hub Atom",
    6,
    ["Cosmos Hub", "Crescent", "Osmosis", "Cosmos Hub", "Crescent", "Osmosis", "Cosmos Hub"],
    "cosmos"
  ),
  arrived("transfer/channel-9/transfer/channel-208/uaxl", "AXL", "Axelar", 6, ["Osmosis", "Axelar"], "axelar"),
  arrived("transfer/channel-116/transfer/channel-6/uusdc", "axlUSDC", "USD Coin", 6, ["Terra", "Axelar"], "axlusdc"),
  arrived("transfer/channel-63/transfer/channel-9/uusdc", "axlUSDC", "USD Coin", 6, ["Kujira", "Axelar"], "axlusdc"),
  arrived("transfer/channel-9/transfer/channel-208/uusdc", "axlUSDC", "USD Coin", 6, ["Osmosis", "Axelar"], "axlusdc"),
  arrived("transfer/channel-17/transfer/channel-141/transfer/channel-208/uusdc", "axlUSDC", "USD Coin", 6, ["Cosmos Hub", "Osmosis", "Axelar"], "axlusdc"),
  arrived("transfer/channel-9/transfer/channel-184/transfer/channel-33/uusdc", "axlUSDC", "USD Coin", 6, ["Osmosis", "UX Chain", "Axelar"], "axlusdc"),
  arrived("transfer/channel-9/transfer/channel-208/weth-wei", "axlWETH", "Wrapped Ether", 18, ["Osmosis", "Axelar"], "axlweth"),
  arrived("transfer/channel-9/transfer/channel-0/transfer/channel-293/wmatic-wei", "axlWMATIC", "Wrapped Matic", 18, ["Osmosis", "Cosmos Hub", "Axelar"]),
  arrived("transfer/channel-9/factory/osmo10n8rv8npx870l69248hnp6djy6pll2yuzzn9x8/BADKID", "BADKID", "BADKID", 6, ["Osmosis"]),
  arrived("transfer/channel-9/transfer/channel-148/uband", "BAND", "Band Protocol", 6, ["Osmosis", "Band Protocol"], "band-protocol"),
  arrived("transfer/channel-9/factory/osmo1q77cw0mmlluxu0wr29fcdd0tdnh78gzhkvhe4n6ulal9qvrtu43qtd0nh8/cac", "CAC", "Cosmos Airdrop Chat", 6, ["Osmosis"]),
  arrived("transfer/channel-70/ucre", "CRE", "Crescent", 6, ["Crescent"]),
  arrived("transfer/channel-9/transfer/channel-298/acudos", "CUDOS", "Cudos", 18, ["Osmosis", "Cudos"], "cudos"),
  arrived("transfer/channel-9/transfer/channel-181/udec", "DEC", "Decentr", 6, ["Osmosis", "Decentr"]),
  arrived("transfer/channel-125/peaka", "DORA", "Dora Vota", 18, ["Dora Vota"]),
  arrived("transfer/channel-129/uelys", "ELYS", "Elys Network", 6, ["Elys Network"]),
  arrived("transfer/channel-9/factory/osmo1k6c8jln7ejuqwtqmay3yvzrg3kueaczl96pk067ldg8u835w0yhsw27twm/alloyed/allETH", "ETH", "Ethereum", 18, ["Osmosis"]),
  arrived("transfer/channel-61/uflix", "FLIX", "Flix", 6, ["OmniFlix"]),
  arrived("transfer/channel-9/factory/osmo14klwqgkmackvx2tqa0trtg69dmy0nrg4ntq4gjgw2za4734r5seqjqm4gm/uibcx", "IBCX", "IBC Index", 6, ["Osmosis"], "ibc-index"),
  arrived("transfer/channel-9/transfer/channel-122/inj", "INJ", "Injective", 18, ["Osmosis", "Injective"], "injective-protocol"),
  arrived("transfer/channel-9/uion", "ION", "Ion DAO", 6, ["Osmosis"], "ion"),
  arrived("transfer/channel-17/transfer/channel-141/uion", "ION", "Ion DAO", 6, ["Cosmos Hub", "Osmosis"], "ion"),
  arrived("transfer/channel-17/transfer/channel-182/uiris", "IRIS", "IRISnet", 6, ["Cosmos Hub", "IRISnet"], "iris-network"),
  arrived("transfer/channel-70/transfer/channel-11/uist", "IST", "Inter Stable Token", 6, ["Crescent", "Agoric"], "inter-stable-token"),
  arrived("transfer/channel-9/transfer/channel-412/ujkl", "JKL", "Jackal", 6, ["Osmosis", "Jackal"], "jackal-protocol"),
  arrived("transfer/channel-35/ujuno", "JUNO", "Juno", 6, ["Juno"], "juno-network"),
  arrived("transfer/channel-24/transfer/channel-14/ujuno", "JUNO", "Juno", 6, ["Sifchain", "Juno"], "juno-network"),
  arrived("transfer/channel-9/transfer/channel-143/ukava", "KAVA", "Kava", 6, ["Osmosis", "Kava"], "kava"),
  arrived("transfer/channel-9/transfer/channel-259/transfer/channel-95/ukava", "KAVA", "Kava", 6, ["Osmosis", "Kujira", "Kava"], "kava"),
  arrived("transfer/channel-63/ukuji", "KUJI", "Kujira", 6, ["Kujira"]),
  arrived("transfer/channel-116/uluna", "LUNA", "Luna", 6, ["Terra"], "terra-luna-2"),
  arrived("transfer/channel-9/transfer/channel-72/uluna", "LUNC", "Luna Classic", 6, ["Osmosis", "Terra Classic"], "terra-luna"),
  arrived("transfer/channel-70/transfer/channel-7/erc20/0x655ecB57432CC1370f65e5dc2309588b71b473A9", "NEOK", "Neokingdom DAO", 18, ["Crescent", "Evmos"]),
  arrived("transfer/channel-17/transfer/channel-569/untrn", "NTRN", "Neutron", 6, ["Cosmos Hub", "Neutron"], "neutron-3"),
  arrived("transfer/channel-9/transfer/channel-258/loki", "ODIN", "ODIN", 6, ["Osmosis", "Odin Protocol"]),
  arrived("transfer/channel-9/uosmo", "OSMO", "Osmosis", 6, ["Osmosis"], "osmosis"),
  arrived("transfer/channel-17/transfer/channel-141/uosmo", "OSMO", "Osmosis", 6, ["Cosmos Hub", "Osmosis"], "osmosis"),
  arrived("transfer/channel-24/transfer/channel-17/uosmo", "OSMO", "Osmosis", 6, ["Sifchain", "Osmosis"], "osmosis"),
  arrived("transfer/channel-35/transfer/channel-0/uosmo", "OSMO", "Osmosis", 6, ["Juno", "Osmosis"], "osmosis"),
  arrived("transfer/channel-17/transfer/channel-277/transfer/channel-1/uosmo", "OSMO", "Osmosis", 6, ["Cosmos Hub", "Kava", "Osmosis"], "osmosis"),
  arrived(
    "transfer/channel-9/transfer/channel-0/transfer/channel-235/transfer/channel-1/uosmo",
    "OSMO",
    "Osmosis",
    6,
    ["Osmosis", "Cosmos Hub", "Secret Network", "Osmosis"],
    "osmosis"
  ),
  arrived("transfer/channel-24/transfer/channel-1/udvpn", "P2P", "Sentinel", 6, ["Sifchain", "Sentinel"], "sentinel"),
  arrived("transfer/channel-9/transfer/channel-2/udvpn", "P2P", "Sentinel", 6, ["Osmosis", "Sentinel"], "sentinel"),
  arrived("transfer/channel-24/rowan", "ROWAN", "Sifchain", 18, ["Sifchain"]),
  arrived("transfer/channel-9/transfer/channel-47/rowan", "ROWAN", "Sifchain", 18, ["Osmosis", "Sifchain"]),
  arrived("transfer/channel-43/uscrt", "SCRT", "Secret Network", 6, ["Secret Network"], "secret"),
  arrived("transfer/channel-35/transfer/channel-48/uscrt", "SCRT", "Secret Network", 6, ["Juno", "Secret Network"], "secret"),
  arrived(
    "transfer/channel-17/transfer/channel-277/transfer/channel-1/transfer/channel-88/uscrt",
    "SCRT",
    "Secret Network",
    6,
    ["Cosmos Hub", "Kava", "Osmosis", "Secret Network"],
    "secret"
  ),
  arrived("transfer/channel-17/transfer/channel-584/usei", "SEI", "Sei", 6, ["Cosmos Hub", "Sei"], "sei-network"),
  arrived("transfer/channel-9/factory/osmo1n6asrjy9754q8y9jsxqf557zmsv3s3xa5m9eg5/uspice", "SPICE", "Spice", 6, ["Osmosis"], "spice-2"),
  arrived("transfer/channel-17/transfer/channel-391/stuluna", "stLUNA", "Stride Staked LUNA", 6, ["Cosmos Hub", "Stride"]),
  arrived("transfer/channel-17/transfer/channel-391/stuosmo", "stOSMO", "Stride Staked OSMO", 6, ["Cosmos Hub", "Stride"], "stride-staked-osmo"),
  arrived("transfer/channel-17/transfer/channel-391/ustrd", "STRD", "Stride", 6, ["Cosmos Hub", "Stride"], "stride"),
  arrived("transfer/channel-17/transfer/channel-342/swth", "SWTH", "Carbon", 8, ["Cosmos Hub", "Carbon"], "switcheo"),
  arrived("transfer/channel-9/transfer/channel-6994/utia", "TIA", "Celestia", 6, ["Osmosis", "Celestia"], "celestia"),
  arrived("transfer/channel-17/transfer/channel-660/ucore", "TX", "TX", 6, ["Cosmos Hub", "TX"], "tx"),
  arrived("transfer/channel-17/transfer/channel-536/uusdc", "USDC", "USDC", 6, ["Cosmos Hub", "Noble"], "usd-coin"),
  arrived("transfer/channel-9/transfer/channel-750/uusdc", "USDC", "USDC", 6, ["Osmosis", "Noble"], "usd-coin"),
  arrived("transfer/channel-9/transfer/channel-259/transfer/channel-62/uusdc", "USDC", "USDC", 6, ["Osmosis", "Kujira", "Noble"], "usd-coin"),
  arrived(
    "transfer/channel-9/transfer/channel-208/transfer/channel-120/transfer/channel-2/transfer/channel-750/uusdc",
    "USDC",
    "USDC",
    6,
    ["Osmosis", "Axelar", "TX", "Osmosis", "Noble"],
    "usd-coin"
  ),
  arrived(
    "transfer/channel-17/transfer/channel-220/erc20:0xa00C59fF5a080D2b954d0c75e46E22a0c371235a",
    "USDC.inj",
    "USDC",
    6,
    ["Cosmos Hub", "Injective"],
    "usd-coin"
  ),
  arrived(
    "transfer/channel-17/transfer/channel-141/transfer/channel-72/uusd",
    "USTC",
    "TerraClassicUSD",
    6,
    ["Cosmos Hub", "Osmosis", "Terra Classic"],
    "terrausd"
  ),
  arrived("transfer/channel-127/uxprt", "XPRT", "Persistence", 6, ["Persistence"], "persistence")
];

function arrived(path: string, symbol: string, name: string, decimals: number, route: string[], coingeckoId: string | null = null): PublishedToken {
  return { path, symbol, name, decimals, route, coingeckoId };
}
