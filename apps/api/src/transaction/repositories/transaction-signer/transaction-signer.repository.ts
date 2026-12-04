import { AkashBlock as Block } from "@akashnetwork/database/dbSchemas/akash";
import { QueryTypes, Sequelize } from "sequelize";
import { inject, singleton } from "tsyringe";

import { CHAIN_DB } from "@src/chain";

export type SignedChainTransaction = { hash: string; height: number; signer: string };

const SIGNED_BETWEEN_HEIGHTS_QUERY = `/* transactions:signed-between-heights */
  SELECT t.hash, t.height, ar.address AS signer
  FROM "transaction" t
  INNER JOIN "addressReference" ar ON ar."transactionId" = t.id AND ar.type = 'Signer'
  WHERE t.height > :afterHeight AND t.height <= :upToHeight
`;

@singleton()
export class TransactionSignerRepository {
  readonly #chainDb: Sequelize;

  constructor(@inject(CHAIN_DB) chainDb: Sequelize) {
    this.#chainDb = chainDb;
  }

  /** A block counts once the indexer has finished with it, which is when the signers of its transactions are written. */
  async findLatestIndexedHeight(): Promise<number | undefined> {
    const height = await Block.max<number | null, Block>("height", { where: { isProcessed: true } });

    return height ?? undefined;
  }

  async findSignedBetween(range: { afterHeight: number; upToHeight: number }): Promise<SignedChainTransaction[]> {
    return await this.#chainDb.query<SignedChainTransaction>(SIGNED_BETWEEN_HEIGHTS_QUERY, { type: QueryTypes.SELECT, replacements: range });
  }
}
