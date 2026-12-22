import type { NetworkPowerHistory, ValidatorPowerHistory } from "@src/http-schemas/validator-power-history.schema";

export interface PowerRow {
  hexAddress: string;
  day: string;
  power: number;
}

export interface PowerDay {
  day: string;
  powerByHexAddress: ReadonlyMap<string, number>;
}

type NetworkPoint = NetworkPowerHistory["points"][number];

const MILLISECONDS_PER_DAY = 86_400_000;
export const MAX_POINTS = 366;
/** Blocks need more than two thirds of the power, so a third of it staying offline is already enough to stop them. */
const HALTING_DIVISOR = 3;

/** The days from `first` to `last` that a chart shows: counted back from the last one, which is always among them. */
export function listShownDays(first: string, last: string): string[] {
  const dayCount = (Date.parse(last) - Date.parse(first)) / MILLISECONDS_PER_DAY + 1;
  const step = Math.ceil(dayCount / MAX_POINTS);

  return Array.from({ length: Math.ceil(dayCount / step) }, (_, index) => addDays(last, -index * step)).reverse();
}

export function addDays(day: string, count: number): string {
  return new Date(Date.parse(day) + count * MILLISECONDS_PER_DAY).toISOString().slice(0, 10);
}

/** Carries every validator's power forward from the last day it changed. `rows` are in day order. */
export function toPowerDays(rows: PowerRow[], shownDays: string[]): PowerDay[] {
  const powers = new Map<string, number>();
  let next = 0;

  return shownDays.map(day => {
    for (; next < rows.length && rows[next].day <= day; next++) {
      powers.set(rows[next].hexAddress, rows[next].power);
    }
    return { day, powerByHexAddress: new Map(powers) };
  });
}

export function toValidatorPoint({ day, powerByHexAddress }: PowerDay, hexAddress: string): ValidatorPowerHistory["points"][number] {
  const power = powerByHexAddress.get(hexAddress) ?? 0;
  const total = sumOf([...powerByHexAddress.values()]);

  return { day, power, share: total > 0 ? power / total : null };
}

export function toNetworkPoint({ day, powerByHexAddress }: PowerDay): NetworkPoint {
  const powers = [...powerByHexAddress.values()].filter(power => power > 0).sort((a, b) => b - a);
  const total = sumOf(powers);
  const shareOfTop = (count: number) => (total > 0 ? sumOf(powers.slice(0, count)) / total : 0);

  return {
    day,
    power: total,
    validators: powers.length,
    top1: shareOfTop(1),
    top5: shareOfTop(5),
    top10: shareOfTop(10),
    validatorsToHalt: powers.findIndex((_, index) => sumOf(powers.slice(0, index + 1)) * HALTING_DIVISOR >= total) + 1
  };
}

function sumOf(powers: number[]) {
  return powers.reduce((sum, power) => sum + power, 0);
}
