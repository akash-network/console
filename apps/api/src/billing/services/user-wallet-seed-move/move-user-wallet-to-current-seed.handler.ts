import { singleton } from "tsyringe";

import { UserWalletSeedMoveService } from "@src/billing/services/user-wallet-seed-move/user-wallet-seed-move.service";
import type { JobHandler, JobPayload, JobPermissions } from "@src/core";
import { MoveUserWalletToCurrentSeed } from "./move-user-wallet-to-current-seed.job";

@singleton()
export class MoveUserWalletToCurrentSeedHandler implements JobHandler<MoveUserWalletToCurrentSeed> {
  public readonly accepts = MoveUserWalletToCurrentSeed;

  /** Funding transactions are unordered, so moves of different wallets run side by side; this bounds how many the signer signs for at once. */
  public readonly concurrency = 8;

  /** With the per-wallet singletonKey of its jobs, keeps two queued moves of one wallet from running at once, which a `standard` queue would not. */
  public readonly policy = "singleton";

  constructor(private readonly userWalletSeedMoveService: UserWalletSeedMoveService) {}

  requiresPermission(): JobPermissions {
    return [];
  }

  /** A failed run is retried as it is, because the move resumes from the record it saved. */
  async handle({ userWalletId }: JobPayload<MoveUserWalletToCurrentSeed>): Promise<void> {
    await this.userWalletSeedMoveService.moveToCurrentSeed(userWalletId);
  }
}
