interface ProvenChain {
  name: string;
  chainId: string;
  /** The numbers of the light clients Akash follows it with. */
  clients: number[];
}

/**
 * Chains proven to be who they say. Anyone can open a channel to a chain that calls itself by a known chain id, so a client is only listed when
 * https://github.com/cosmos/chain-registry (CC BY 4.0) lists a channel over it, or the known chain's own nodes answered that their end points back to it.
 */
const PROVEN_CHAINS: ProvenChain[] = [
  { name: "Agoric", chainId: "agoric-3", clients: [133] },
  { name: "Archway", chainId: "archway-1", clients: [166] },
  { name: "Axelar", chainId: "axelar-dojo-1", clients: [136] },
  { name: "BitCanna", chainId: "bitcanna-1", clients: [137] },
  { name: "Cosmos Hub", chainId: "cosmoshub-4", clients: [8, 9, 14, 16, 31, 53] },
  { name: "Crescent", chainId: "crescent-1", clients: [132] },
  { name: "Cronos", chainId: "cronosmainnet_25-1", clients: [95] },
  { name: "Cronos POS Chain", chainId: "crypto-org-chain-mainnet-1", clients: [48, 54] },
  { name: "Dora Vota", chainId: "vota-ash", clients: [183] },
  { name: "Elys Network", chainId: "elys-1", clients: [191] },
  { name: "Fetch.ai", chainId: "fetchhub-4", clients: [143] },
  { name: "IRISnet", chainId: "irishub-1", clients: [44] },
  { name: "Juno", chainId: "juno-1", clients: [82, 84, 90, 203] },
  { name: "Kava", chainId: "kava_2222-10", clients: [91] },
  { name: "Kujira", chainId: "kaiyo-1", clients: [126] },
  { name: "LUXA Network", chainId: "luxa-1", clients: [217] },
  { name: "OmniFlix", chainId: "omniflixhub-1", clients: [119] },
  { name: "Osmosis", chainId: "osmosis-1", clients: [18, 55] },
  { name: "Persistence", chainId: "core-1", clients: [12, 15, 149, 188] },
  { name: "Regen", chainId: "regen-1", clients: [47, 57, 151] },
  { name: "Secret Network", chainId: "secret-4", clients: [102] },
  { name: "Sentinel", chainId: "sentinelhub-2", clients: [45, 58, 152] },
  { name: "Sifchain", chainId: "sifchain-1", clients: [61] },
  { name: "Sommelier", chainId: "sommelier-3", clients: [153] },
  { name: "Stargaze", chainId: "stargaze-1", clients: [192] },
  { name: "Starname", chainId: "iov-mainnet-ibc", clients: [59] },
  { name: "Terra", chainId: "phoenix-1", clients: [105, 125, 129, 167, 173] }
];

const CHAIN_BY_CLIENT = new Map<string, ProvenChain>(PROVEN_CHAINS.flatMap(chain => chain.clients.map(client => [`07-tendermint-${client}`, chain])));

/** Checks the chain id too, since other networks number their clients the same way. */
export function provenChainName(client: string, chainId: string | null): string | null {
  const chain = CHAIN_BY_CLIENT.get(client);
  return chain && chain.chainId === chainId ? chain.name : null;
}
