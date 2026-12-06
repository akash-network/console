import { type Job, JOB_NAME } from "@src/core";

export function moveUserWalletToCurrentSeedKeyFor(network: string, userWalletId: number): string {
  return `${network}.${userWalletId}`;
}

/** Moves one user wallet to the address the current seed gives it; enqueue it with the key above, so one wallet is never moved by two runs at once. */
export class MoveUserWalletToCurrentSeed implements Job {
  static readonly [JOB_NAME] = "MoveUserWalletToCurrentSeed";
  readonly name = MoveUserWalletToCurrentSeed[JOB_NAME];
  readonly version = 1;

  constructor(public readonly data: { userWalletId: number }) {}
}
