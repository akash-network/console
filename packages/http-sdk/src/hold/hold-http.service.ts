import { type ChainHeight, getAtHeight } from "../utils/getAtHeight";
import type { HttpClient } from "../utils/httpClient";
import { loadWithPagination } from "../utils/pagination.utils";

export interface HeldBalance {
  address: string;
  coins: { denom: string; amount: string }[];
}

const MAX_PAGE_SIZE = 1000;

export class HoldHttpService {
  constructor(private readonly httpClient: HttpClient) {}

  /** The chain still serves frozen wallets under the "pending" name they had before akash v2.4.0. */
  async getFrozenWallets(at?: ChainHeight): Promise<string[]> {
    return loadWithPagination<string>("/akash/hold/v1/pending_wallets", "wallets", MAX_PAGE_SIZE, this.#clientAt(at));
  }

  async getHeldBalances(at?: ChainHeight): Promise<HeldBalance[]> {
    return loadWithPagination<HeldBalance>("/akash/hold/v1/balances", "balances", MAX_PAGE_SIZE, this.#clientAt(at));
  }

  #clientAt(at?: ChainHeight) {
    return { get: (url: string) => getAtHeight(this.httpClient, url, at) };
  }
}
