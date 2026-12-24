const UAKT_PER_AKT = 1_000_000;

/** Names the groups by the AKT their accounts hold, smallest group first as the API lists them. */
export function toGroupLabels(minimums: string[]): string[] {
  return minimums.map((minimum, index) => {
    const next = minimums[index + 1];

    if (next === undefined) return `${formatRoundAkt(minimum)} AKT or more`;
    if (Number(minimum) === 0) return `Less than ${formatRoundAkt(next)} AKT`;
    return `${formatRoundAkt(minimum)} to ${formatRoundAkt(next)} AKT`;
  });
}

function formatRoundAkt(uakt: string) {
  return (Number(uakt) / UAKT_PER_AKT).toLocaleString("en-US", { notation: "compact" });
}
