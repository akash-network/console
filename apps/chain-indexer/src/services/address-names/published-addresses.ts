import type { NamedAddress } from "@src/services/address-names/derived-addresses";

export interface PublishedAddress extends NamedAddress {
  kind: "exchange" | "community";
  source: string;
}

const DEFILLAMA = "https://github.com/DefiLlama/DefiLlama-Adapters/blob/main";

/** Every entry names the public page that says who owns the address. Never take one from another explorer's tags. */
export const PUBLISHED_ADDRESSES: PublishedAddress[] = [
  ...exchangeWallets("Gate.io", `${DEFILLAMA}/projects/gate-io/index.js`, [
    "akash1xunyznpjmj9jv5e2zwngp2qrzmulr2gg4rvesv",
    "akash155svs6sgxe55rnvs6ghprtqu0mh69kehwgz2ee",
    "akash1jm068whkhkxk48gx80ppm2m0nwy677prm92ys3"
  ]),
  ...exchangeWallets("Gate US", `${DEFILLAMA}/cex/gate-us.js`, [
    "akash1ny7sr4sehuhu3uyv53ln5qh4s6wd7dn5pmzd0n",
    "akash1xm7q4xv75udvq6y62jmhhjwjchnsrjadankf4v"
  ]),
  ...exchangeWallets("KuCoin", `${DEFILLAMA}/projects/kucoin/index.js`, [
    "akash1n55cksydqdza62cm8v5m2k9mgyvcq52x8g0thx",
    "akash1d5rp4gj69wc8fa458m76vt8eyneuf25ayn4sr5",
    "akash1mdqlr9kcmd4hlg7nktqcyyelypg75kcyseznnu",
    "akash1kcqwyej33fwzl03pflvf0qlvjmmtt0aaqz69fl",
    "akash10fkghnsujk99ppjy69pcjwrzt4c5pencpsxx7x",
    "akash15y4gsk32lxm934j8gp65qte0juygd248tetjvd"
  ]),
  {
    address: "akash1aagclq778tq4ga0lke3wrd3mgw0rt3cc6670dp",
    name: "Solana migration pause guardian",
    kind: "community",
    source: "https://github.com/akash-network/website/blob/main/src/content/Docs/learn/akash-migrate/mainnet/index.md"
  }
];

function exchangeWallets(name: string, source: string, addresses: string[]): PublishedAddress[] {
  return addresses.map(address => ({ address, name, kind: "exchange", source }));
}
