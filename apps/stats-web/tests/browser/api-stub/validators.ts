import type { Validator } from "@/services/explorer-api/explorer-api.service";

const UPTIME_WINDOW = 10_000;

export const EXPLORER_VALIDATORS: Validator[] = [
  validatorOf("Aurora Validators", { tokens: "30000000000000", votingPowerShare: 0.3, commission: "0.050000000000000000", cast: 17, missed: 0 }),
  validatorOf("Borealis", { tokens: "25000000000000", votingPowerShare: 0.25, commission: "0.010000000000000000", cast: 173, missed: 25 }),
  validatorOf("Cirrus", { tokens: "24000000000000", votingPowerShare: 0.24, commission: "0.200000000000000000", cast: 90, missed: 1200 }),
  validatorOf("Drizzle", { tokens: "21000000000000", votingPowerShare: 0.21, commission: "0.100000000000000000", cast: 0, missed: 3 }),
  validatorOf("Eclipse", { tokens: "4000000000", votingPowerShare: null, commission: "0.030000000000000000", cast: 40, missed: null })
];

function validatorOf(
  moniker: string,
  input: { tokens: string; votingPowerShare: number | null; commission: string; cast: number; missed: number | null }
): Validator {
  const address = moniker.toLowerCase().replace(" ", "");
  const isActive = input.votingPowerShare !== null;

  return {
    moniker,
    operatorAddress: `akashvaloper1${address}`,
    accountAddress: `akash1${address}`,
    consensusAddress: `akashvalcons1${address}`,
    hexAddress: null,
    identity: null,
    website: null,
    avatarUrl: null,
    status: isActive ? "bonded" : "unbonded",
    jailed: !isActive,
    tokens: input.tokens,
    votingPowerShare: input.votingPowerShare,
    delegatorShares: input.tokens,
    commission: { rate: input.commission, maxRate: "0.200000000000000000", maxChangeRate: "0.010000000000000000" },
    uptime: {
      window: UPTIME_WINDOW,
      fromHeight: 30_064_278,
      toHeight: 30_074_277,
      signed: input.missed === null ? 0 : UPTIME_WINDOW - input.missed,
      missed: input.missed ?? 0,
      ratio: input.missed === null ? null : (UPTIME_WINDOW - input.missed) / UPTIME_WINDOW
    },
    votingRecord: { createdTime: null, possible: 173, cast: input.cast }
  };
}
