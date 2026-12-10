import { inject, singleton } from "tsyringe";

import { insertChunked } from "@src/db/insert-chunked";
import { StakingUnbondings } from "@src/db/schema";
import { requireAccountId } from "@src/pipeline/balance/account-interner.service";
import type { ChainTransaction } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import type { StakingUnbondingBlockChanges } from "@src/staking/staking-unbonding-deriver";

/** Appends the unbonding log inside the block transaction; rows are keyed by (height, ordinal) and conflict-ignoring, so committing a block again changes nothing. */
@singleton()
export class StakingUnbondingWriter {
  readonly #logger: LoggerService;

  constructor(@inject(LoggerService) logger: LoggerService) {
    this.#logger = logger;
    this.#logger.setContext("STAKING_UNBONDING_WRITER");
  }

  async write(tx: ChainTransaction, blocks: StakingUnbondingBlockChanges[], accountIds: Map<string, number>): Promise<void> {
    for (const block of blocks) {
      for (const warning of block.warnings) {
        this.#logger.warn({ event: "STAKING_UNBONDING_EVENT_MALFORMED", warning });
      }
    }

    await insertChunked(
      tx,
      StakingUnbondings,
      blocks.flatMap(block =>
        block.unbondings.map(unbonding => ({
          height: block.height,
          ordinal: unbonding.ordinal,
          txIndex: unbonding.txIndex,
          type: unbonding.type,
          delegatorAccountId: requireAccountId(accountIds, unbonding.delegator),
          validatorOperatorAddress: unbonding.validator,
          amount: unbonding.amount,
          completionTime: unbonding.completionTime,
          creationHeight: unbonding.creationHeight
        }))
      )
    );
  }
}
