import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { UserWalletRepository } from "@src/billing/repositories";
import {
  MoveUserWalletToCurrentSeed,
  moveUserWalletToCurrentSeedKeyFor
} from "@src/billing/services/user-wallet-seed-move/move-user-wallet-to-current-seed.job";
import { UserWalletSeedMoveService } from "@src/billing/services/user-wallet-seed-move/user-wallet-seed-move.service";
import { type CreateLogger, JobQueueService, LOGGER_FACTORY } from "@src/core";
import { TxService } from "@src/core/services";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";

export type QueuedUserWalletSeedMove = { userWalletId: number; heldSince: Date; startsAfter: Date };

/** Holds a user wallet and queues its move to the current seed for the moment anything signed before the hold has landed. */
@singleton()
export class UserWalletSeedMoveQueueService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly userWalletRepository: UserWalletRepository,
    private readonly userWalletSeedMoveService: UserWalletSeedMoveService,
    private readonly jobQueueService: JobQueueService,
    private readonly txService: TxService,
    private readonly coreConfigService: CoreConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: UserWalletSeedMoveQueueService.name });
  }

  /** The hold and the job are written together, so a wallet is never left held with no move coming to end the hold. */
  async queue(address: string): Promise<QueuedUserWalletSeedMove> {
    const queued = await this.txService.transaction(async () => {
      const wallet = await this.userWalletRepository.findOneByAddress(address);
      const heldSince = wallet && (await this.userWalletRepository.holdForSeedMove(wallet.id));

      if (!wallet || !heldSince) throw createError(404, "No user wallet has this address", { address });

      const startsAfter = this.userWalletSeedMoveService.signedBeforeHoldLandsBy(heldSince);
      await this.jobQueueService.enqueue(new MoveUserWalletToCurrentSeed({ userWalletId: wallet.id }), {
        singletonKey: moveUserWalletToCurrentSeedKeyFor(this.coreConfigService.get("NETWORK"), wallet.id),
        startAfter: startsAfter
      });

      return { userWalletId: wallet.id, heldSince, startsAfter };
    });

    this.#logger.info({ event: "USER_WALLET_SEED_MOVE_QUEUED", ...queued });

    return queued;
  }
}
