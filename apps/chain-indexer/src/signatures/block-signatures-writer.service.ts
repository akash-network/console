import { inject, singleton } from "tsyringe";

import type { EnvConfig } from "@src/config/env.config";
import { insertChunked } from "@src/db/insert-chunked";
import { BlockSignatures } from "@src/db/schema";
import type { DecodedBlock } from "@src/pipeline/decoded-block";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { ConsensusAddressInterner } from "@src/signatures/consensus-address-interner";
import type { DecodedLastCommit } from "@src/signatures/last-commit";

export type BlockSignaturesRow = typeof BlockSignatures.$inferInsert;

/** Twice Akash's block time, so a replay over the window from the archive still falls inside the horizon if blocks slow down. */
const WRITE_HORIZON_MS_PER_BLOCK = 12_000;

/**
 * Keeps the precommits of recent blocks only: a block older than the window's horizon writes nothing, so a historical backfill never fills a
 * table the jobs role would prune again. Rows are keyed by the committed height and conflict-ignoring, so committing a block again changes nothing.
 */
@singleton()
export class BlockSignaturesWriter {
  readonly #interner: ConsensusAddressInterner;
  readonly #horizonMs: number;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(APP_CONFIG) config: EnvConfig) {
    this.#interner = new ConsensusAddressInterner(db);
    this.#horizonMs = config.VALIDATOR_SIGNATURE_WINDOW_BLOCKS * WRITE_HORIZON_MS_PER_BLOCK;
  }

  /** Called before the commit transaction opens, so the interned ids are never rolled back under the cache. */
  async prepare(blocks: DecodedBlock[]): Promise<BlockSignaturesRow[]> {
    const oldestWrittenTime = Date.now() - this.#horizonMs;
    const commits = blocks.flatMap(block => (block.lastCommit && block.datetime.getTime() >= oldestWrittenTime ? [block.lastCommit] : []));
    const ids = await this.#interner.intern(commits.flatMap(commit => [...commit.signed, ...commit.nil, ...commit.missed]));

    return commits.map(commit => toRow(commit, ids));
  }

  async write(tx: ChainTransaction, rows: BlockSignaturesRow[]): Promise<void> {
    await insertChunked(tx, BlockSignatures, rows);
  }
}

function toRow(commit: DecodedLastCommit, ids: ReadonlyMap<string, number>): BlockSignaturesRow {
  const idsOf = (addresses: string[]) => addresses.map(address => ids.get(address) as number);

  return {
    height: commit.height,
    signedValidatorIds: idsOf(commit.signed),
    nilValidatorIds: idsOf(commit.nil),
    missedValidatorIds: idsOf(commit.missed),
    unidentifiedMissedCount: commit.unidentifiedMissedCount
  };
}
