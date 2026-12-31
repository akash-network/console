import { lte, sql } from "drizzle-orm";
import chunk from "lodash/chunk";
import { singleton } from "tsyringe";

import { INSERT_CHUNK_SIZE } from "@src/db/insert-chunk-size";
import { ValidatorPowerDays } from "@src/db/schema";
import type { ChainTransaction } from "@src/providers/db.provider";
import type { ValidatorPowerDay } from "@src/staking/validator-power";

/** Keeps the power of the highest block of each day, so the order in which ranges are committed, and committing one again, change nothing. */
@singleton()
export class ValidatorPowerWriter {
  async write(tx: ChainTransaction, days: ValidatorPowerDay[]): Promise<void> {
    for (const rows of chunk(days, INSERT_CHUNK_SIZE)) {
      await tx
        .insert(ValidatorPowerDays)
        .values(rows)
        .onConflictDoUpdate({
          target: [ValidatorPowerDays.hexAddress, ValidatorPowerDays.day],
          set: { power: sql`excluded.power`, height: sql`excluded.height` },
          setWhere: lte(ValidatorPowerDays.height, sql`excluded.height`)
        });
    }
  }
}
