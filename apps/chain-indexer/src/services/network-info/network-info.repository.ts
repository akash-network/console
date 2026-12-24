import { eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { ChainSoftware, FeeCoin, NetworkParams } from "@src/db/schema";
import { NetworkInfo } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

const SINGLETON_ID = 1;

const SNAPSHOT_COLUMNS = {
  height: NetworkInfo.height,
  time: NetworkInfo.time,
  supply: NetworkInfo.supply,
  bondDenom: NetworkInfo.bondDenom,
  bondedTokens: NetworkInfo.bondedTokens,
  notBondedTokens: NetworkInfo.notBondedTokens,
  bondedRatio: NetworkInfo.bondedRatio,
  inflation: NetworkInfo.inflation,
  annualProvisions: NetworkInfo.annualProvisions,
  communityPool: NetworkInfo.communityPool,
  params: NetworkInfo.params,
  software: NetworkInfo.software
};

export interface NetworkInfoSnapshot {
  height: number;
  time: Date;
  supply: FeeCoin[];
  bondDenom: string;
  bondedTokens: string;
  notBondedTokens: string;
  bondedRatio: string | null;
  inflation: string;
  annualProvisions: string;
  communityPool: FeeCoin[];
  params: NetworkParams;
  /** Null in a snapshot taken before versions were read. */
  software: ChainSoftware | null;
}

/** The single latest network-info snapshot: each run replaces it, and an older height never overwrites a newer one. */
@singleton()
export class NetworkInfoRepository {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  /** Returns false when a snapshot at a higher height is already stored, as when two jobs pods overlap during a rolling deploy. */
  async save(snapshot: NetworkInfoSnapshot): Promise<boolean> {
    const row = { id: SINGLETON_ID, ...snapshot, updatedAt: new Date() };
    const written = await this.#db
      .insert(NetworkInfo)
      .values(row)
      .onConflictDoUpdate({ target: NetworkInfo.id, set: row, setWhere: sql`${NetworkInfo.height} <= excluded.height` })
      .returning({ height: NetworkInfo.height });
    return written.length > 0;
  }

  async findLatest(): Promise<NetworkInfoSnapshot | null> {
    const [snapshot] = await this.#db.select(SNAPSHOT_COLUMNS).from(NetworkInfo).where(eq(NetworkInfo.id, SINGLETON_ID));
    return snapshot ?? null;
  }
}
