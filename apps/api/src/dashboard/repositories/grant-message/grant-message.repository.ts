import { MsgGrant } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { QueryTypes, type Sequelize } from "sequelize";
import { inject, singleton } from "tsyringe";

import { CHAIN_DB } from "@src/chain";

export interface GrantMessage {
  height: number;
  grantedAt: Date;
  data: Uint8Array;
}

const MSG_GRANT_TYPE_URL = `/${MsgGrant.$type}`;

@singleton()
export class GrantMessageRepository {
  readonly #chainDb: Sequelize;

  constructor(@inject(CHAIN_DB) chainDb: Sequelize) {
    this.#chainDb = chainDb;
  }

  async findFirstHeightOf(address: string): Promise<number | undefined> {
    const [row] = await this.#chainDb.query<{ height: number | null }>(
      `/* grant-message:firstHeightOf */ SELECT MIN(height) AS height FROM "addressReference" WHERE address = :address`,
      { type: QueryTypes.SELECT, replacements: { address } }
    );

    return row?.height ?? undefined;
  }

  /** Returns the grants of every granter, oldest first: the index stores no sender for a grant, so the caller keeps the granter it wants. */
  async findBetweenHeights({ firstHeight, lastHeight }: { firstHeight: number; lastHeight: number }): Promise<GrantMessage[]> {
    return await this.#chainDb.query<GrantMessage>(
      `/* grant-message:betweenHeights */
      SELECT m.height, b.datetime AS "grantedAt", m.data
      FROM message m
      INNER JOIN transaction t ON t.id = m."txId"
      INNER JOIN block b ON b.height = m.height
      WHERE m.height >= :firstHeight
        AND m.height <= :lastHeight
        AND m.type = :type
        AND NOT t."hasProcessingError"
      ORDER BY m.height, t.index, m.index`,
      { type: QueryTypes.SELECT, replacements: { firstHeight, lastHeight, type: MSG_GRANT_TYPE_URL } }
    );
  }
}
