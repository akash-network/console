import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, BlockSignatures, ConsensusAddresses, Validators } from "@src/db/schema";
import type { BlockSignatureList, BlockSigner } from "@src/http-schemas/blocks.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

/** Who signed a block, by validator. Signatures are stored for the recent window only, and a block's arrive with the block after it. */
@singleton()
export class BlockSignaturesService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async getByHeight(height: number): Promise<BlockSignatureList | null> {
    const [signatures] = await this.#db.select().from(BlockSignatures).where(eq(BlockSignatures.height, height));

    if (!signatures) {
      return await this.#explainMissingSignatures(height);
    }

    const signersById = await this.#loadSigners([...signatures.signedValidatorIds, ...signatures.nilValidatorIds, ...signatures.missedValidatorIds]);
    const pickSigners = (ids: number[]) => {
      const picked = new Set(ids);
      return signersById.filter(({ id }) => picked.has(id)).map(({ signer }) => signer);
    };

    return {
      status: "recorded",
      signed: pickSigners(signatures.signedValidatorIds),
      votedNil: pickSigners(signatures.nilValidatorIds),
      missed: pickSigners(signatures.missedValidatorIds),
      unidentifiedMissedCount: signatures.unidentifiedMissedCount
    };
  }

  async #explainMissingSignatures(height: number): Promise<BlockSignatureList | null> {
    const [newest] = await this.#db.select({ height: Blocks.height }).from(Blocks).orderBy(desc(Blocks.height)).limit(1);
    const [block] = await this.#db.select({ height: Blocks.height }).from(Blocks).where(eq(Blocks.height, height));
    if (!block) return null;

    return { status: height === newest.height ? "pending" : "not_kept", signed: [], votedNil: [], missed: [], unidentifiedMissedCount: 0 };
  }

  /** Largest stake first, then by address so equal stakes keep their order between reads. */
  async #loadSigners(ids: number[]): Promise<{ id: number; signer: BlockSigner }[]> {
    if (ids.length === 0) return [];

    const rows = await this.#db
      .select({
        id: ConsensusAddresses.id,
        hexAddress: ConsensusAddresses.hexAddress,
        operatorAddress: Validators.operatorAddress,
        moniker: Validators.moniker,
        avatarUrl: Validators.keybaseAvatarUrl
      })
      .from(ConsensusAddresses)
      .leftJoin(Validators, eq(Validators.hexAddress, ConsensusAddresses.hexAddress))
      .where(inArray(ConsensusAddresses.id, ids))
      .orderBy(sql`${Validators.tokens} DESC NULLS LAST`, asc(ConsensusAddresses.hexAddress));

    return rows.map(({ id, ...signer }) => ({ id, signer }));
  }
}
