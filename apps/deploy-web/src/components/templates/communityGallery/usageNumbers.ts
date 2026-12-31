const COMPACT_COUNT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function formatCount(count: number): string {
  return COMPACT_COUNT.format(count);
}

export function formatStillUp(share: number, after: "24 h" | "7 days" = "24 h"): string {
  return `${Math.round(share * 100)}% still up after ${after}`;
}

export function pluralize(count: number, singular: string): string {
  return `${formatCount(count)} ${count === 1 ? singular : `${singular}s`}`;
}
