export const UNREADABLE_SHELL_STATUS = "shell_unavailable";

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

/** A service placed in two groups on one provider gets a row per lease, and a probe writes all its rows in one insert, so rows sharing a timestamp count as one probe. */
function measureStreak(rows: UnreadableGpuServiceRow[]): UnreadableGpuServiceStreak {
  const newestFirst = [...rows].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  const firstReadable = newestFirst.findIndex(row => row.shellStatus !== UNREADABLE_SHELL_STATUS);
  const streak = firstReadable === -1 ? newestFirst : newestFirst.slice(0, firstReadable);

  return { service: newestFirst[0].service, provider: newestFirst[0].provider, probes: new Set(streak.map(row => row.createdAt.getTime())).size };
}
