import { BaseAccount, ModuleAccount } from "cosmjs-types/cosmos/auth/v1beta1/auth";
import { QueryAccountResponse } from "cosmjs-types/cosmos/auth/v1beta1/query";
import type { Coin } from "cosmjs-types/cosmos/base/v1beta1/coin";
import type { BaseVestingAccount } from "cosmjs-types/cosmos/vesting/v1beta1/vesting";
import { ContinuousVestingAccount, DelayedVestingAccount, PeriodicVestingAccount, PermanentLockedAccount } from "cosmjs-types/cosmos/vesting/v1beta1/vesting";

import type { FeeCoin } from "@src/db/schema";
import type { AddressAccount, AddressVesting } from "@src/http-schemas/address-holdings.schema";
import { bytesOf } from "@src/staking/validator-rewards-query";

const DEC_ONE = 10n ** 18n;

type VestingSchedule = Omit<AddressVesting, "unreleased">;

/** Reads the account the chain answered with, valuing its vesting schedule at `time`; null when the address has no account. */
export function decodeAccount(value: string | null, time: Date): AddressAccount | null {
  const account = value ? QueryAccountResponse.decode(bytesOf(value)).account : undefined;
  if (!account) {
    return null;
  }

  switch (account.typeUrl) {
    case BaseAccount.typeUrl:
      return { type: "base", moduleName: null, vesting: null };
    case ModuleAccount.typeUrl:
      return { type: "module", moduleName: ModuleAccount.decode(account.value).name, vesting: null };
    case ContinuousVestingAccount.typeUrl:
      return toVestingAccount(continuousSchedule(ContinuousVestingAccount.decode(account.value)), time);
    case DelayedVestingAccount.typeUrl:
      return toVestingAccount(delayedSchedule(DelayedVestingAccount.decode(account.value)), time);
    case PeriodicVestingAccount.typeUrl:
      return toVestingAccount(periodicSchedule(PeriodicVestingAccount.decode(account.value)), time);
    case PermanentLockedAccount.typeUrl:
      return toVestingAccount(permanentSchedule(PermanentLockedAccount.decode(account.value)), time);
    default:
      return { type: "other", moduleName: null, vesting: null };
  }
}

function toVestingAccount(schedule: VestingSchedule, time: Date): AddressAccount {
  return { type: "vesting", moduleName: null, vesting: { ...schedule, unreleased: unreleasedCoins(schedule, time) } };
}

function continuousSchedule({ baseVestingAccount, startTime }: ContinuousVestingAccount): VestingSchedule {
  return { ...vestingTerms("continuous", baseVestingAccount), startTime: toIsoTime(startTime), releases: [] };
}

function delayedSchedule({ baseVestingAccount }: DelayedVestingAccount): VestingSchedule {
  const terms = vestingTerms("delayed", baseVestingAccount);
  return { ...terms, startTime: null, releases: terms.endTime ? [{ time: terms.endTime, coins: terms.original }] : [] };
}

function periodicSchedule({ baseVestingAccount, startTime, vestingPeriods }: PeriodicVestingAccount): VestingSchedule {
  let releaseTime = startTime;
  const releases = vestingPeriods.map(({ length, amount }) => {
    releaseTime += length;
    return { time: toIsoTime(releaseTime), coins: toCoins(amount) };
  });

  return { ...vestingTerms("periodic", baseVestingAccount), startTime: toIsoTime(startTime), releases };
}

function permanentSchedule({ baseVestingAccount }: PermanentLockedAccount): VestingSchedule {
  return { ...vestingTerms("permanent", baseVestingAccount), startTime: null, endTime: null, releases: [] };
}

function vestingTerms(kind: AddressVesting["kind"], account: BaseVestingAccount | undefined) {
  return { kind, original: toCoins(account?.originalVesting ?? []), endTime: account ? toIsoTime(account.endTime) : null };
}

/** The part of the original vesting the chain still holds back at `time`, whether it sits in the balance or is staked. */
function unreleasedCoins(schedule: VestingSchedule, time: Date): FeeCoin[] {
  return schedule.original
    .map(({ denom, amount }) => ({ denom, amount: (BigInt(amount) - releasedAmount(schedule, denom, BigInt(amount), time)).toString() }))
    .filter(({ amount }) => amount !== "0");
}

function releasedAmount(schedule: VestingSchedule, denom: string, original: bigint, time: Date): bigint {
  if (schedule.kind === "continuous") {
    return continuouslyReleasedAmount(schedule, original, time);
  }

  return schedule.releases
    .filter(release => Date.parse(release.time) <= time.getTime())
    .flatMap(({ coins }) => coins)
    .reduce((sum, coin) => (coin.denom === denom ? sum + BigInt(coin.amount) : sum), 0n);
}

function continuouslyReleasedAmount({ startTime, endTime }: VestingSchedule, original: bigint, time: Date): bigint {
  const start = toUnixSeconds(startTime);
  const end = toUnixSeconds(endTime);
  const now = BigInt(Math.floor(time.getTime() / 1000));

  if (now <= start) return 0n;
  if (now >= end) return original;
  return roundedQuotient(original * roundedQuotient((now - start) * DEC_ONE, end - start), DEC_ONE);
}

/** Rounds a tie to the even side, as the chain does. */
function roundedQuotient(dividend: bigint, divisor: bigint): bigint {
  const floor = dividend / divisor;
  const twiceRemainder = (dividend % divisor) * 2n;
  const isRoundedUp = twiceRemainder > divisor || (twiceRemainder === divisor && floor % 2n === 1n);

  return isRoundedUp ? floor + 1n : floor;
}

function toUnixSeconds(time: string | null): bigint {
  return time ? BigInt(Date.parse(time) / 1000) : 0n;
}

function toIsoTime(unixSeconds: bigint): string {
  return new Date(Number(unixSeconds) * 1000).toISOString();
}

function toCoins(coins: Coin[]): FeeCoin[] {
  return coins.map(({ denom, amount }) => ({ denom, amount }));
}
