import { singleton } from "tsyringe";

import { insertChunked } from "@src/db/insert-chunked";
import { StakeChanges } from "@src/db/schema";
import { requireAccountId } from "@src/pipeline/balance/account-interner.service";
import type { ChainTransaction } from "@src/providers/db.provider";
import type { StakeChangeBlockChanges } from "@src/staking/stake-change-deriver";

/** Appends the stake movements inside the block transaction; rows are keyed by (height, ordinal) and conflict-ignoring, so committing a block again changes nothing. */
@singleton()
export class StakeChangeWriter {
  async write(tx: ChainTransaction, blocks: StakeChangeBlockChanges[], accountIds: Map<string, number>): Promise<void> {
    await insertChunked(
      tx,
      StakeChanges,
      blocks.flatMap(({ height, changes }) =>
        changes.map(({ ordinal, txIndex, type, delegator, validator, otherValidator, amount }) => ({
          height,
          ordinal,
          txIndex,
          type,
          delegatorAccountId: requireAccountId(accountIds, delegator),
          validatorAccountId: requireAccountId(accountIds, validator),
          otherValidatorAccountId: otherValidator ? requireAccountId(accountIds, otherValidator) : null,
          amount
        }))
      )
    );
  }
}
