import { and, desc, eq, lt } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, Validators } from "@src/db/schema";
import type { ListValidatorBlocksQuery, ValidatorBlocks } from "@src/http-schemas/validators.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

/** The blocks a validator proposed, read backwards through the proposer index so a validator that rarely proposes costs no more than a busy one. */
@singleton()
export class ValidatorBlocksService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list(operatorAddress: string, { limit, before }: ListValidatorBlocksQuery): Promise<ValidatorBlocks | null> {
    const [validator] = await this.#db.select({ hexAddress: Validators.hexAddress }).from(Validators).where(eq(Validators.operatorAddress, operatorAddress));
    if (!validator) return null;
    if (validator.hexAddress === null) return { blocks: [], nextCursor: null };

    const rows = await this.#db
      .select({ height: Blocks.height, datetime: Blocks.datetime, hash: Blocks.hash, transactionCount: Blocks.txCount })
      .from(Blocks)
      .where(and(eq(Blocks.proposerAddress, validator.hexAddress), before === undefined ? undefined : lt(Blocks.height, before)))
      .orderBy(desc(Blocks.height))
      .limit(limit + 1);
    const blocks = rows.slice(0, limit).map(row => ({ ...row, datetime: row.datetime.toISOString(), hash: toHex(row.hash) }));

    return { blocks, nextCursor: rows.length > limit ? blocks[limit - 1].height : null };
  }
}
