import { QueryTypes, type Sequelize } from "sequelize";
import { inject, singleton } from "tsyringe";

import { CHAIN_DB } from "@src/chain";

const MSG_FREEZE_TYPE_URL = "/akash.hold.v1.MsgFreeze";

@singleton()
export class OwnerFreezeRepository {
  readonly #chainDb: Sequelize;

  constructor(@inject(CHAIN_DB) chainDb: Sequelize) {
    this.#chainDb = chainDb;
  }

  /** A wallet can freeze itself only once, so each successful freeze is one wallet; the first height keeps the lookup on the message height index. */
  async countBetweenHeights({ firstHeight, lastHeight }: { firstHeight: number; lastHeight?: number }): Promise<number> {
    const [row] = await this.#chainDb.query<{ count: string }>(
      `/* owner-freeze:countBetweenHeights */
      SELECT COUNT(*) AS count
      FROM message m
      INNER JOIN transaction t ON t.id = m."txId"
      WHERE m.height >= :firstHeight
        AND (:lastHeight::integer IS NULL OR m.height <= :lastHeight)
        AND m.type = :type
        AND NOT t."hasProcessingError"`,
      { type: QueryTypes.SELECT, replacements: { firstHeight, lastHeight: lastHeight ?? null, type: MSG_FREEZE_TYPE_URL } }
    );

    return Number(row.count);
  }
}
