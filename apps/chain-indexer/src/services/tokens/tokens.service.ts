import { inject, singleton } from "tsyringe";

import type { Token, TokenList } from "@src/http-schemas/tokens.schema";
import { NetworkInfoRepository } from "@src/services/network-info/network-info.repository";
import type { PublishedToken } from "@src/services/tokens/published-tokens";
import { PUBLISHED_TOKENS } from "@src/services/tokens/published-tokens";
import { denomOfPath } from "@src/services/tokens/token-denom";
import type { TokenRow } from "@src/services/tokens/tokens.repository";
import { TokensRepository } from "@src/services/tokens/tokens.repository";

const MAX_PRICE_AGE_MS = 24 * 60 * 60 * 1_000;

const PUBLISHED_TOKEN_BY_DENOM = new Map(PUBLISHED_TOKENS.map(token => [denomOfPath(token.path), token]));

/** Every token the chain has a supply of or knows the path of, named only where a public registry names that exact path. */
@singleton()
export class TokensService {
  readonly #repository: TokensRepository;
  readonly #networkInfo: NetworkInfoRepository;

  constructor(@inject(TokensRepository) repository: TokensRepository, @inject(NetworkInfoRepository) networkInfo: NetworkInfoRepository) {
    this.#repository = repository;
    this.#networkInfo = networkInfo;
  }

  async list(now = new Date()): Promise<TokenList | null> {
    const [snapshot, rows] = await Promise.all([this.#networkInfo.findLatest(), this.#repository.list()]);
    if (!snapshot) return null;

    const rowByDenom = new Map(rows.map(row => [row.denom, row]));
    const supplyByDenom = new Map(snapshot.supply.map(({ denom, amount }) => [denom, amount]));
    const communityPoolByDenom = new Map(snapshot.communityPool.map(({ denom, amount }) => [denom, amount.split(".")[0]]));
    const denoms = [...new Set([...supplyByDenom.keys(), ...rowByDenom.keys()])].sort();

    return {
      height: snapshot.height,
      time: snapshot.time.toISOString(),
      tokens: denoms.map(denom => ({
        ...describe(denom, rowByDenom.get(denom), PUBLISHED_TOKEN_BY_DENOM.get(denom), now),
        supply: supplyByDenom.get(denom) ?? "0",
        communityPool: communityPoolByDenom.get(denom) ?? "0"
      }))
    };
  }
}

function describe(denom: string, row: TokenRow | undefined, published: PublishedToken | undefined, now: Date): Omit<Token, "supply" | "communityPool"> {
  const hasFreshPrice = !!row?.pricedAt && now.getTime() - row.pricedAt.getTime() < MAX_PRICE_AGE_MS;

  return {
    denom,
    path: row?.path ?? published?.path ?? null,
    symbol: published?.symbol ?? null,
    name: published?.name ?? null,
    decimals: published?.decimals ?? null,
    route: published?.route ?? [],
    holders: row?.holderCount ?? null,
    priceUsd: hasFreshPrice ? Number(row.priceUsd) : null
  };
}
