export const UNREADABLE_SHELL_STATUS = "shell_unavailable";

/** Above the gap between pg-boss retries of one attempt and below the 15 minutes between the first two scheduled probes. */
const MIN_MS_BETWEEN_PROBES = 10 * 60_000;

export type UnreadableGpuServiceRow = {
  service: string;
  provider: string;
  createdAt: Date;
  shellStatus: string;
};

export type UnreadableGpuServiceStreak = { service: string; provider: string; probes: number };

/** A probe that wrote no row for the service neither adds to nor breaks its streak, so a flaking provider cannot reset it. */
export function findUnreadableGpuServiceStreak(
  rows: UnreadableGpuServiceRow[],
  unreadableServices: string[],
  minProbes: number
): UnreadableGpuServiceStreak | null {
  const streaks = [...groupByServiceAndProvider(rows.filter(row => unreadableServices.includes(row.service))).values()].map(measureStreak);
  const strongest = streaks.reduce<UnreadableGpuServiceStreak | null>((best, streak) => (streak.probes > (best?.probes ?? 0) ? streak : best), null);

  return strongest && strongest.probes >= minProbes ? strongest : null;
}

function groupByServiceAndProvider(rows: UnreadableGpuServiceRow[]): Map<string, UnreadableGpuServiceRow[]> {
  const grouped = new Map<string, UnreadableGpuServiceRow[]>();

  for (const row of rows) {
    const key = `${row.service}/${row.provider}`;
    grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }

  return grouped;
}

/** A service placed in two groups on one provider gets a row per lease, and a probe writes all its rows in one insert, so rows sharing a timestamp are one probe that any readable row makes readable. */
function measureStreak(rows: UnreadableGpuServiceRow[]): UnreadableGpuServiceStreak {
  const readableProbes = new Set(rows.filter(row => row.shellStatus !== UNREADABLE_SHELL_STATUS).map(row => row.createdAt.getTime()));
  const probesNewestFirst = [...new Set(rows.map(row => row.createdAt.getTime()))].sort((left, right) => right - left);
  const firstReadable = probesNewestFirst.findIndex(probe => readableProbes.has(probe));
  const streak = firstReadable === -1 ? probesNewestFirst : probesNewestFirst.slice(0, firstReadable);

  return { service: rows[0].service, provider: rows[0].provider, probes: countSpacedProbes(streak) };
}

/** pg-boss reruns a failed attempt within minutes, and the rows of those reruns must not pass for later probes. */
function countSpacedProbes(probesNewestFirst: number[]): number {
  let counted = 0;
  let lastCounted = Infinity;

  for (const probe of probesNewestFirst) {
    if (lastCounted - probe < MIN_MS_BETWEEN_PROBES) continue;
    counted++;
    lastCounted = probe;
  }

  return counted;
}
