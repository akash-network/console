import type { Validator } from "@/services/explorer-api/explorer-api.service";

/** A third of the voting power is enough to stop the chain from agreeing on blocks. */
const HALTING_SHARE = 1 / 3;

export interface ValidatorRow {
  rank: number;
  operatorAddress: string;
  moniker: string;
  isActive: boolean;
  isJailed: boolean;
  votingPowerUakt: number;
  votingPowerShare: number;
  cumulativeShare: number;
  commission: number;
  /** What a delegator earns in a year after the validator's commission; unknown while the network's own rate is. */
  apr: number | undefined;
  votesCast: number;
  votesPossible: number;
  voteShare: number;
  missedBlocks: number;
  uptime: number | undefined;
}

export type ValidatorSortKey = Extract<
  keyof ValidatorRow,
  "rank" | "moniker" | "votingPowerUakt" | "cumulativeShare" | "commission" | "apr" | "voteShare" | "missedBlocks" | "uptime"
>;

export interface ValidatorSort {
  key: ValidatorSortKey;
  isDescending: boolean;
}

/** Expects the validators as the API lists them, most voting power first. */
export function toValidatorRows(validators: Validator[], stakingApr: number | undefined): ValidatorRow[] {
  let cumulativeShare = 0;

  return validators.map((validator, index) => {
    const votingPowerShare = validator.votingPowerShare ?? 0;
    const commission = Number(validator.commission.rate ?? 0);
    const { cast, possible } = validator.votingRecord;
    const isActive = validator.status === "bonded";
    cumulativeShare += votingPowerShare;

    return {
      rank: index + 1,
      operatorAddress: validator.operatorAddress,
      moniker: validator.moniker?.trim() || validator.operatorAddress,
      isActive,
      isJailed: validator.jailed,
      votingPowerUakt: Number(validator.tokens ?? 0),
      votingPowerShare,
      cumulativeShare,
      commission,
      apr: isActive && stakingApr !== undefined ? stakingApr * (1 - commission) : undefined,
      votesCast: cast,
      votesPossible: possible,
      voteShare: possible > 0 ? cast / possible : 0,
      missedBlocks: validator.uptime.missed,
      uptime: validator.uptime.ratio ?? undefined
    };
  });
}

export function searchValidatorRows(rows: ValidatorRow[], search: string) {
  const terms = search.trim().toLowerCase();

  return rows.filter(({ moniker, operatorAddress }) => moniker.toLowerCase().includes(terms) || operatorAddress === terms);
}

/** Keeps the rows without a value last in both directions, since they are not the lowest. */
export function sortValidatorRows(rows: ValidatorRow[], { key, isDescending }: ValidatorSort) {
  return [...rows].sort((a, b) => {
    const [left, right] = [a[key], b[key]];
    if (left === undefined || right === undefined) return Number(left === undefined) - Number(right === undefined);

    const order = typeof left === "string" ? left.localeCompare(String(right)) : left - Number(right);
    return isDescending ? -order : order;
  });
}

export type ValidatorAverages = Record<"commission" | "apr" | "voteShare" | "uptime", number | undefined>;

export function averageValidatorRows(rows: ValidatorRow[]): ValidatorAverages {
  return {
    commission: averageOf(rows.map(({ commission }) => commission)),
    apr: averageOf(rows.map(({ apr }) => apr)),
    voteShare: averageOf(rows.filter(({ votesPossible }) => votesPossible > 0).map(({ voteShare }) => voteShare)),
    uptime: averageOf(rows.map(({ uptime }) => uptime))
  };
}

function averageOf(values: Array<number | undefined>) {
  const known = values.filter(value => value !== undefined);

  return known.length > 0 ? known.reduce((sum, value) => sum + value, 0) / known.length : undefined;
}

export function countValidatorsToHalt(rows: ValidatorRow[]) {
  const index = rows.findIndex(({ cumulativeShare }) => cumulativeShare >= HALTING_SHARE);

  return index === -1 ? undefined : index + 1;
}
