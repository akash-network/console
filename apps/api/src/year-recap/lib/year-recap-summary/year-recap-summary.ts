import { YEAR_RECAP_MONTHS, type YearRecapWindow } from "../year-recap-window/year-recap-window";

export interface DeploymentsOnDay {
  /** UTC day as YYYY-MM-DD. */
  date: string;
  deployments: number;
}

export interface RecapLease {
  dseq: string;
  providerAddress: string;
  country: string | null;
  createdAt: Date;
  /** Null while the lease is still open. */
  closedAt: Date | null;
  /** Thousandths of a CPU. */
  cpuUnits: number;
  gpuUnits: number;
  memoryBytes: number;
  storageBytes: number;
  gpuModels: string[];
}

export interface YearRecapLeaseSummary {
  computeHours: number;
  longestRunningDays: number;
  providers: number;
  /** Ordered by the hours leased there, most first. */
  countries: string[];
  biggest: Pick<RecapLease, "cpuUnits" | "memoryBytes" | "storageBytes">;
  gpu?: {
    gpuHours: number;
    /** Ordered by GPU-hours, most first. */
    models: string[];
    maxAtOnce: number;
  };
}

export interface YearRecapActivity {
  deployments: number;
  /** One count per month of the window, January first. */
  monthlyDeployments: number[];
  daysDeployed: number;
  bids: number;
  /** Absent for someone who deployed but never leased. */
  leases?: YearRecapLeaseSummary;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

interface ClippedLease extends RecapLease {
  start: number;
  end: number;
  hours: number;
}

export function summarizeYearActivity(input: {
  window: YearRecapWindow;
  deploymentsPerDay: DeploymentsOnDay[];
  bids: number;
  leases: RecapLease[];
}): YearRecapActivity {
  const monthlyDeployments = Array.from({ length: YEAR_RECAP_MONTHS }, () => 0);
  for (const { date, deployments } of input.deploymentsPerDay) {
    monthlyDeployments[Number(date.slice(5, 7)) - 1] += deployments;
  }

  const leases = clipToWindow(input.leases, input.window);

  return {
    deployments: sum(monthlyDeployments),
    monthlyDeployments,
    daysDeployed: input.deploymentsPerDay.length,
    bids: input.bids,
    ...(leases.length > 0 && { leases: summarizeLeases(leases) })
  };
}

/** Only the part of a lease that ran inside the window counts, and an open lease runs to the window's end. */
function clipToWindow(leases: RecapLease[], window: YearRecapWindow): ClippedLease[] {
  return leases
    .map(lease => {
      const start = Math.max(lease.createdAt.getTime(), window.from.getTime());
      const end = Math.min(lease.closedAt?.getTime() ?? window.to.getTime(), window.to.getTime());

      return { ...lease, start, end, hours: (end - start) / HOUR_MS };
    })
    .filter(lease => lease.hours > 0);
}

function summarizeLeases(leases: ClippedLease[]): YearRecapLeaseSummary {
  const gpuLeases = leases.filter(lease => lease.gpuUnits > 0);
  const [biggest] = [...leases].sort((a, b) => b.cpuUnits - a.cpuUnits || b.memoryBytes - a.memoryBytes);

  return {
    computeHours: sum(leases.map(lease => lease.hours)),
    longestRunningDays: longestRunningDays(leases),
    providers: new Set(leases.map(lease => lease.providerAddress)).size,
    countries: rankedByWeight(leases.flatMap(lease => (lease.country ? [[lease.country, lease.hours] as const] : []))),
    biggest: { cpuUnits: biggest.cpuUnits, memoryBytes: biggest.memoryBytes, storageBytes: biggest.storageBytes },
    ...(gpuLeases.length > 0 && {
      gpu: {
        gpuHours: sum(gpuLeases.map(gpuHoursOf)),
        models: rankedByWeight(gpuLeases.flatMap(lease => lease.gpuModels.map(model => [model, gpuHoursOf(lease)] as const))),
        maxAtOnce: maxGpusAtOnce(gpuLeases)
      }
    })
  };
}

function gpuHoursOf(lease: ClippedLease): number {
  return lease.hours * lease.gpuUnits;
}

/** A deployment runs from its first lease opening to its last one closing. */
function longestRunningDays(leases: ClippedLease[]): number {
  const spans = new Map<string, { start: number; end: number }>();

  for (const { dseq, start, end } of leases) {
    const span = spans.get(dseq);
    spans.set(dseq, span ? { start: Math.min(span.start, start), end: Math.max(span.end, end) } : { start, end });
  }

  return Math.floor(Math.max(...[...spans.values()].map(span => span.end - span.start)) / DAY_MS);
}

/** A lease closing at the instant another opens frees its GPUs first, so a redeploy doesn't count them twice. */
function maxGpusAtOnce(leases: ClippedLease[]): number {
  const changes = leases
    .flatMap(lease => [
      { at: lease.start, gpus: lease.gpuUnits },
      { at: lease.end, gpus: -lease.gpuUnits }
    ])
    .sort((a, b) => a.at - b.at || a.gpus - b.gpus);

  let running = 0;
  let max = 0;
  for (const change of changes) {
    running += change.gpus;
    max = Math.max(max, running);
  }

  return max;
}

function rankedByWeight(entries: ReadonlyArray<readonly [string, number]>): string[] {
  const weights = new Map<string, number>();
  for (const [name, weight] of entries) {
    weights.set(name, (weights.get(name) ?? 0) + weight);
  }

  return [...weights.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
