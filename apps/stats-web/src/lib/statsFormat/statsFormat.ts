import { bytesToShrink } from "@/lib/unitUtils";

export const EMPTY_VALUE = "—";

export function formatNumber(value: number | undefined) {
  return value === undefined ? EMPTY_VALUE : Math.round(value).toLocaleString("en-US");
}

/** For counts that can fall between two whole ones, such as a daily average or the ticks of an axis. */
export function formatCountTick(value: number) {
  return value.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

/** Values that would round up to "1000.00M" or "1000.0K" move to the next suffix instead. */
const MIN_BILLIONS = 999_995_000;
const MIN_MILLIONS = 999_950;

export function formatCompact(value: number | undefined) {
  if (value === undefined) return EMPTY_VALUE;

  const magnitude = Math.abs(value);

  if (magnitude >= MIN_BILLIONS) return `${(value / 1e9).toFixed(2)}B`;
  if (magnitude >= MIN_MILLIONS) return `${(value / 1e6).toFixed(2)}M`;
  if (magnitude >= 1e4) return `${(value / 1e3).toFixed(1)}K`;

  return formatNumber(value);
}

/** Keeps the ticks of a small amount apart, where whole numbers would repeat. */
export function formatAxisAmount(value: number) {
  return Math.abs(value) >= 100 ? formatCompact(value) : value.toLocaleString("en-US", { maximumSignificantDigits: 3 });
}

const UAKT_PER_AKT = 1_000_000;

export function formatAkt(uakt: number | string) {
  const akt = Number(uakt) / UAKT_PER_AKT;
  const magnitude = Math.abs(akt);

  return `${magnitude >= 1e4 ? formatCompact(akt) : akt.toLocaleString("en-US", { maximumFractionDigits: magnitude >= 1 ? 2 : 6 })} AKT`;
}

/** With its sign, for an amount that came or went. */
export function formatAktChange(uakt: number | string) {
  return `${Number(uakt) > 0 ? "+" : ""}${formatAkt(uakt)}`;
}

export function formatUsd(value: number | undefined, { compact = false } = {}) {
  if (value === undefined) return EMPTY_VALUE;

  return `$${compact ? formatCompact(value) : formatNumber(value)}`;
}

/** For what somebody holds, where the cents count. */
export function formatUsdAmount(value: number | undefined) {
  if (value === undefined) return EMPTY_VALUE;
  if (value > 0 && value < 0.01) return "< $0.01";

  return value.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** For a list of values far apart, where the small ones need their cents and the large ones have no room for them. */
export function formatUsdValue(value: number | undefined) {
  return value !== undefined && value >= 10_000 ? formatUsd(value, { compact: true }) : formatUsdAmount(value);
}

export function formatUsdPrice(value: number | undefined) {
  return value === undefined ? EMPTY_VALUE : `$${value.toFixed(2)}`;
}

/** Many tokens are worth a small part of a cent, so a price keeps its first digits wherever they start. */
export function formatTokenPrice(value: number | undefined) {
  if (value === undefined) return EMPTY_VALUE;

  return value < 1 ? `$${value.toLocaleString("en-US", { maximumSignificantDigits: 4 })}` : formatUsdAmount(value);
}

export function formatBytes(value: number | undefined) {
  if (value === undefined) return EMPTY_VALUE;

  const { value: shrunk, unit } = bytesToShrink(value);

  return `${shrunk.toFixed(shrunk >= 100 ? 0 : shrunk >= 10 ? 1 : 2)} ${unit}`;
}

export function formatPercent(value: number | undefined, { signed = false } = {}) {
  if (value === undefined) return EMPTY_VALUE;

  return `${signed && value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

/** A share from 0 to 1, as a percentage. */
export function formatShare(share: number | undefined) {
  if (share === undefined) return EMPTY_VALUE;
  if (share > 0 && share < 0.0001) return "< 0.01%";

  return `${(share * 100).toFixed(2)}%`;
}

export function formatDelta(percent: number, period: string) {
  return `${percent >= 0 ? "↗ +" : "↘ "}${percent.toFixed(1)}% · ${period}`;
}

export function formatShortDate(time: number) {
  return new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function formatLongDate(time: number) {
  return new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function formatMonth(time: number) {
  return new Date(time).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

export function formatDateTime(time: number) {
  return `${formatLongDate(time)}, ${new Date(time).toISOString().slice(11, 16)} UTC`;
}

export function formatAgo(time: number, now = Date.now()) {
  const seconds = Math.max(1, Math.floor((now - time) / 1000));

  if (seconds < 60) return `${seconds}s ago`;

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);

  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

export function formatDuration(seconds: number | null | undefined) {
  if (seconds === undefined || seconds === null) return EMPTY_VALUE;

  const total = Math.max(0, Math.round(seconds));

  if (total < 60) return `${total}s`;
  if (total < 3600) return joinUnits(Math.floor(total / 60), "m", total % 60, "s");
  if (total < 86_400) return joinUnits(Math.floor(total / 3600), "h", Math.floor((total % 3600) / 60), "m");

  return joinUnits(Math.floor(total / 86_400), "d", Math.floor((total % 86_400) / 3600), "h");
}

function joinUnits(major: number, majorUnit: string, minor: number, minorUnit: string) {
  return minor ? `${major}${majorUnit} ${minor}${minorUnit}` : `${major}${majorUnit}`;
}

const SHORTENED_ADDRESS_LENGTH = 19;

export function formatAddress(address: string) {
  if (address.length <= SHORTENED_ADDRESS_LENGTH) return address;

  return `${address.slice(0, 12)}…${address.slice(-6)}`;
}

export function formatHash(hash: string) {
  return `${hash.slice(0, 6)}…${hash.slice(-4)}`;
}
