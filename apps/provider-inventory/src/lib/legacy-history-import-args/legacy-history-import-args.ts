import { parseArgs } from "node:util";

export interface LegacyHistoryImportArgs {
  /** First UTC day to import as YYYY-MM-DD, or the legacy history's first day when absent. */
  from?: string;
  /** Last UTC day to import, inclusive, as YYYY-MM-DD. */
  to: string;
  dryRun: boolean;
  batchSize: number;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_IN_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_BATCH_SIZE = 500;
/** A page is inserted in one statement, and Postgres takes at most 65,535 parameters per statement at 23 per provider. */
export const MAX_BATCH_SIZE = 1000;

export function parseLegacyHistoryImportArgs(argv: string[], now: Date): LegacyHistoryImportArgs {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "batch-size": { type: "string" }
    }
  });

  const yesterday = toDay(new Date(now.getTime() - DAY_IN_MS));
  const from = values.from === undefined ? undefined : parseDay("--from", values.from);
  const to = values.to === undefined ? yesterday : parseDay("--to", values.to);

  if (to > yesterday) {
    throw new Error(`--to must be ${yesterday} or earlier: today belongs to the daily stats recorder`);
  }

  if (from !== undefined && from > to) {
    throw new Error(`--from ${from} is after --to ${to}`);
  }

  return { from, to, dryRun: values["dry-run"], batchSize: parseBatchSize(values["batch-size"]) };
}

export function toDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseDay(option: string, value: string): string {
  if (!DAY_PATTERN.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) || toDay(new Date(`${value}T00:00:00.000Z`)) !== value) {
    throw new Error(`${option} must be a UTC day as YYYY-MM-DD, got "${value}"`);
  }

  return value;
}

function parseBatchSize(value: string | undefined): number {
  if (value === undefined) return DEFAULT_BATCH_SIZE;

  const batchSize = Number(value);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
    throw new Error(`--batch-size must be an integer from 1 to ${MAX_BATCH_SIZE}, got "${value}"`);
  }

  return batchSize;
}
