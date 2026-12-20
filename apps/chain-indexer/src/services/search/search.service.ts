import type { SQL } from "drizzle-orm";
import { asc, eq, ilike, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, Proposals, Transactions, Validators } from "@src/db/schema";
import type { SearchResult } from "@src/http-schemas/search.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { SearchTarget } from "@src/services/search/search-query";
import { classifySearchQuery } from "@src/services/search/search-query";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

export const MAX_SEARCH_RESULTS = 10;

const VALIDATOR_RESULT_COLUMNS = { operatorAddress: Validators.operatorAddress, moniker: Validators.moniker };

/**
 * Resolves a search box query to the entities it names. Blocks, transactions, accounts and proposals are read through their primary,
 * unique or hash indexes; validators are a few hundred rows, so matching their addresses and monikers needs no index.
 */
@singleton()
export class SearchService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async search(query: string): Promise<SearchResult[]> {
    const results = await this.#lookUp(classifySearchQuery(query));
    return results.slice(0, MAX_SEARCH_RESULTS);
  }

  async #lookUp(target: SearchTarget): Promise<SearchResult[]> {
    switch (target.kind) {
      case "height":
        return [...(await this.#findBlock(target.height)), ...(await this.#findProposal(target.height))];
      case "hash":
        return [...(await this.#findTransaction(target.hash)), ...(await this.#findBlockByHash(target.hash))];
      case "accountAddress":
        return [...(await this.#findAccount(target.address)), ...(await this.#findValidators(eq(Validators.accountAddress, target.address)))];
      case "operatorAddress":
        return await this.#findValidators(eq(Validators.operatorAddress, target.address));
      case "consensusAddress":
        return await this.#findValidators(eq(Validators.hexAddress, target.hexAddress));
      case "monikerPrefix":
        return await this.#findValidators(ilike(Validators.moniker, `${escapeLikePattern(target.prefix)}%`));
    }
  }

  async #findBlock(height: number): Promise<SearchResult[]> {
    const rows = await this.#db.select({ height: Blocks.height }).from(Blocks).where(eq(Blocks.height, height));
    return rows.map(row => ({ type: "block", height: row.height }));
  }

  async #findBlockByHash(hash: string): Promise<SearchResult[]> {
    const rows = await this.#db
      .select({ height: Blocks.height })
      .from(Blocks)
      .where(eq(Blocks.hash, Buffer.from(hash, "hex")))
      .limit(MAX_SEARCH_RESULTS);
    return rows.map(row => ({ type: "block", height: row.height }));
  }

  async #findProposal(id: number): Promise<SearchResult[]> {
    const rows = await this.#db.select({ id: Proposals.id, title: Proposals.title }).from(Proposals).where(eq(Proposals.id, id));
    return rows.map(row => ({ type: "proposal", id: row.id, title: row.title }));
  }

  async #findTransaction(hash: string): Promise<SearchResult[]> {
    const rows = await this.#db
      .select({ hash: Transactions.hash, height: Transactions.height })
      .from(Transactions)
      .where(eq(Transactions.hash, Buffer.from(hash, "hex")))
      .limit(MAX_SEARCH_RESULTS);
    return rows.map(row => ({ type: "transaction", hash: toHex(row.hash), height: row.height }));
  }

  async #findAccount(address: string): Promise<SearchResult[]> {
    const rows = await this.#db.select({ address: Accounts.address }).from(Accounts).where(eq(Accounts.address, address));
    return rows.map(row => ({ type: "account", address: row.address }));
  }

  async #findValidators(filter: SQL): Promise<SearchResult[]> {
    const rows = await this.#db
      .select(VALIDATOR_RESULT_COLUMNS)
      .from(Validators)
      .where(filter)
      .orderBy(sql`${Validators.tokens} DESC NULLS LAST`, asc(Validators.operatorAddress))
      .limit(MAX_SEARCH_RESULTS);
    return rows.map(row => ({ type: "validator", operatorAddress: row.operatorAddress, moniker: row.moniker }));
  }
}

function escapeLikePattern(text: string): string {
  return text.replace(/[\\%_]/g, character => `\\${character}`);
}
