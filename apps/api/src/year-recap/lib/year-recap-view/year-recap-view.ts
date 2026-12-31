import type { YearRecapActivity, YearRecapLeaseSummary } from "../year-recap-summary/year-recap-summary";
import type { YearRecapWindow } from "../year-recap-window/year-recap-window";

export interface YearRecapStat {
  value: string;
  unit?: string;
  label: string;
}

export interface YearRecapMonthBar {
  letter: string;
  heightPx: number;
  isBusiest: boolean;
}

/** Everything the email prints, already worded; a block the person has no data for is absent, so no zero is ever shown. */
export interface YearRecapView {
  year: number;
  windowLabel: string;
  greeting: string;
  deployments: string;
  /** As in "Top 15%"; absent for the lower half of builders. */
  topPercent?: number;
  months: YearRecapMonthBar[];
  busiestMonth: string;
  stats: YearRecapStat[];
  whereItRan?: { providers: string; countries?: string; countryNames?: string };
  gpus?: { models: string[]; gpuHours: string; maxAtOnce?: string };
  biggestDeployment?: { cpu: string; memory: string; storage?: string };
  builders?: string;
  /** Only for someone who deployed but never leased, whose recap ends by pointing at the step they missed. */
  nextStep?: string;
}

export interface YearRecapViewInput {
  window: YearRecapWindow;
  user: { name?: string | null; memberSince?: Date | null };
  activity: YearRecapActivity;
  community: { builders: number; topPercent: number };
}

/** Below this many deploying days the count reads as thin, so a stat everyone has takes its place. */
const MIN_DAYS_DEPLOYED_SHOWN = 3;
const MIN_LONGEST_RUNNING_DAYS_SHOWN = 2;
const MIN_GPUS_AT_ONCE_SHOWN = 2;
const MAX_STATS = 4;
const MAX_COUNTRY_NAMES = 4;
const MAX_GPU_MODELS = 4;
const MAX_BAR_HEIGHT_PX = 92;
const MIN_BAR_HEIGHT_PX = 3;
const LOWEST_RANK_SHOWN = 50;
const RANK_BUCKETS = [1, 5, 10, 15, 20, 25, 30, 40, LOWEST_RANK_SHOWN];

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_MONTH_NAMES = MONTH_NAMES.map(name => name.slice(0, 3));

const GB = 1024 ** 3;
const MB = 1024 ** 2;

export function buildYearRecapView({ window, user, activity, community }: YearRecapViewInput): YearRecapView {
  const { leases } = activity;
  const gpus = leases && gpusOf(leases);

  return {
    year: window.year,
    windowLabel: windowLabelOf(window),
    greeting: user.name ? `Hi ${user.name}, here's your year.` : "Here's your year.",
    deployments: formatCount(activity.deployments),
    topPercent: RANK_BUCKETS.find(bucket => community.topPercent <= bucket),
    months: monthBarsOf(activity.monthlyDeployments),
    busiestMonth: busiestMonthOf(activity.monthlyDeployments),
    stats: statsOf(activity, user.memberSince),
    ...(leases && { whereItRan: whereItRanOf(leases) }),
    ...(gpus ? { gpus } : leases && { biggestDeployment: biggestDeploymentOf(leases) }),
    ...(community.builders > 0 && { builders: formatCount(community.builders) }),
    ...(!leases && { nextStep: nextStepOf(activity) })
  };
}

function nextStepOf({ deployments, bids }: YearRecapActivity): string {
  if (bids === 0) return "Your next deployment is one accepted bid away from going live.";

  const yours = deployments === 1 ? "Your deployment" : "Your deployments";

  return `${yours} drew ${counted(bids, "bid")} from providers. Accept one and it goes live in minutes.`;
}

function windowLabelOf({ from, to, year }: YearRecapWindow): string {
  const lastDay = new Date(to.getTime() - 1);

  return `${SHORT_MONTH_NAMES[from.getUTCMonth()]} ${from.getUTCDate()} – ${SHORT_MONTH_NAMES[lastDay.getUTCMonth()]} ${lastDay.getUTCDate()}, ${year}`;
}

function monthBarsOf(monthlyDeployments: number[]): YearRecapMonthBar[] {
  const max = Math.max(...monthlyDeployments);
  const busiest = monthlyDeployments.indexOf(max);

  return monthlyDeployments.map((deployments, month) => ({
    letter: MONTH_NAMES[month][0],
    heightPx: Math.max(MIN_BAR_HEIGHT_PX, Math.round((MAX_BAR_HEIGHT_PX * deployments) / max)),
    isBusiest: month === busiest
  }));
}

function busiestMonthOf(monthlyDeployments: number[]): string {
  const max = Math.max(...monthlyDeployments);

  return `${MONTH_NAMES[monthlyDeployments.indexOf(max)]}, ${counted(max, "deployment")}`;
}

function statsOf(activity: YearRecapActivity, memberSince?: Date | null): YearRecapStat[] {
  const memberSinceStat = memberSince && { value: `${SHORT_MONTH_NAMES[memberSince.getUTCMonth()]} ${memberSince.getUTCFullYear()}`, label: "Member since" };
  const showsDaysDeployed = activity.daysDeployed >= MIN_DAYS_DEPLOYED_SHOWN;
  const longestRunningDays = activity.leases?.longestRunningDays ?? 0;
  const computeHours = Math.round(activity.leases?.computeHours ?? 0);

  const stats = [
    showsDaysDeployed ? { value: formatCount(activity.daysDeployed), label: "Days you deployed" } : memberSinceStat,
    longestRunningDays >= MIN_LONGEST_RUNNING_DAYS_SHOWN && { value: formatCount(longestRunningDays), unit: "days", label: "Longest-running deployment" },
    computeHours > 0 && { value: formatCount(computeHours), unit: "h", label: "Compute hours" },
    activity.bids > 0 && { value: formatCount(activity.bids), label: "Bids from providers" },
    showsDaysDeployed && memberSinceStat
  ];

  return stats.filter(stat => !!stat).slice(0, MAX_STATS);
}

function whereItRanOf({ providers, countries }: YearRecapLeaseSummary): YearRecapView["whereItRan"] {
  const hiddenCountries = countries.length - MAX_COUNTRY_NAMES;

  return {
    providers: counted(providers, "provider"),
    ...(countries.length > 0 && {
      countries: countries.length === 1 ? "1 country" : `${countries.length} countries`,
      countryNames: [...countries.slice(0, MAX_COUNTRY_NAMES), ...(hiddenCountries > 0 ? [`+${hiddenCountries} more`] : [])].join(" · ")
    })
  };
}

function gpusOf({ gpu }: YearRecapLeaseSummary): YearRecapView["gpus"] {
  const gpuHours = Math.round(gpu?.gpuHours ?? 0);
  if (!gpu || gpuHours === 0) return undefined;

  return {
    models: gpu.models.slice(0, MAX_GPU_MODELS),
    gpuHours: formatCount(gpuHours),
    ...(gpu.maxAtOnce >= MIN_GPUS_AT_ONCE_SHOWN && { maxAtOnce: `${formatCount(gpu.maxAtOnce)} GPUs` })
  };
}

function biggestDeploymentOf({ biggest }: YearRecapLeaseSummary): YearRecapView["biggestDeployment"] {
  return {
    cpu: `${formatCpu(biggest.cpuUnits)} vCPU`,
    memory: `${formatBytes(biggest.memoryBytes)} RAM`,
    ...(biggest.storageBytes > 0 && { storage: formatBytes(biggest.storageBytes) })
  };
}

function formatBytes(bytes: number): string {
  return bytes >= GB ? `${formatDecimal(bytes / GB)} GB` : `${Math.max(1, Math.round(bytes / MB))} MB`;
}

function counted(count: number, noun: string): string {
  return `${formatCount(count)} ${noun}${count === 1 ? "" : "s"}`;
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

/** Akash allocates CPU down to 0.01, which one decimal would round to zero. */
const MIN_CPU_UNITS_WITH_ONE_DECIMAL = 100;

function formatCpu(cpuUnits: number): string {
  return (cpuUnits / 1000).toLocaleString("en-US", { maximumFractionDigits: cpuUnits < MIN_CPU_UNITS_WITH_ONE_DECIMAL ? 2 : 1 });
}

function formatDecimal(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 1 });
}
