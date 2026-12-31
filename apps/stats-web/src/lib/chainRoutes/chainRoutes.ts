import type { ChainRoute, ChainTransfer, RouteTraffic } from "@/services/explorer-api/explorer-api.service";

export type TrafficPeriod = "day" | "week" | "month";
export type RouteStatus = "working" | "failing" | "idle" | "expired" | "frozen" | "closed" | "unfinished" | "unknown";
export type TransferOutcome = "received" | "refused" | "timed_out" | "waiting";
export type TransferDirection = ChainTransfer["direction"];

export interface TransferFilters {
  direction?: TransferDirection;
  outcome?: TransferOutcome;
}

export const TRAFFIC_PERIODS: Array<{ value: TrafficPeriod; label: string; days: number }> = [
  { value: "day", label: "24 hours", days: 1 },
  { value: "week", label: "7 days", days: 7 },
  { value: "month", label: "30 days", days: 30 }
];

export const ROUTE_STATUS_LABELS: Record<RouteStatus, string> = {
  working: "Working",
  failing: "Nothing arrives",
  idle: "Idle",
  expired: "Not working",
  frozen: "Not working",
  closed: "Closed",
  unfinished: "Never opened",
  unknown: "Not known"
};

export const ROUTE_STATUS_REASONS: Record<RouteStatus, string> = {
  working: "Tokens arrived over this route in the last 30 days.",
  failing: "Tokens were sent over this route in the last 30 days, but none have arrived.",
  idle: "This route is open, but nothing moved over it in the last 30 days.",
  expired: "Akash lost track of the other chain because nobody kept the route up to date, so nothing can move over it.",
  frozen: "Akash stopped trusting this route after somebody proved that the other chain misbehaved, so nothing can move over it.",
  closed: "This route was closed for good.",
  unfinished: "Somebody started to open this route and never finished.",
  unknown: "Akash does not tell whether this route still works."
};

/** Long after most transfers have arrived or given up. */
const LATE_AFTER_MS = 60 * 60 * 1000;

export function toRouteStatus({ state, clientStatus, arrivals, departures }: ChainRoute): RouteStatus {
  if (state === "closed") return "closed";
  if (state === "opening") return "unfinished";
  if (clientStatus === "expired" || clientStatus === "frozen") return clientStatus;
  if (clientStatus !== "active") return "unknown";

  const { transfers, arrived } = sumTraffic([arrivals.month, departures.month]);
  if (transfers === 0) return "idle";
  return arrived > 0 ? "working" : "failing";
}

export function isUsable(route: ChainRoute) {
  return ["working", "failing", "idle"].includes(toRouteStatus(route));
}

/** The busiest of late first, then the one used last. */
export function sortRoutes(routes: ChainRoute[]): ChainRoute[] {
  const monthlyTransfers = ({ arrivals, departures }: ChainRoute) => arrivals.month.transfers + departures.month.transfers;
  const lastUse = (route: ChainRoute) => lastUsedAt(route) ?? 0;

  return [...routes].sort((a, b) => monthlyTransfers(b) - monthlyTransfers(a) || lastUse(b) - lastUse(a) || a.channel - b.channel);
}

export function lastUsedAt({ arrivals, departures }: ChainRoute): number | undefined {
  const times = [arrivals.lastTransferAt, departures.lastTransferAt].flatMap(time => (time ? Date.parse(time) : []));
  return times.length > 0 ? Math.max(...times) : undefined;
}

export function sumTraffic(traffic: RouteTraffic[]): RouteTraffic {
  return traffic.reduce(
    (total, { transfers, arrived, failed, valueUsd, withoutPrice }) => ({
      transfers: total.transfers + transfers,
      arrived: total.arrived + arrived,
      failed: total.failed + failed,
      valueUsd: total.valueUsd + valueUsd,
      withoutPrice: total.withoutPrice + withoutPrice
    }),
    { transfers: 0, arrived: 0, failed: 0, valueUsd: 0, withoutPrice: 0 }
  );
}

/** A chain only goes by its name when that is proven; otherwise by the id it gives itself. */
export function chainLabel({ chainName, chainId }: Pick<ChainRoute, "chainName" | "chainId">) {
  return chainName ?? chainId ?? "Unknown chain";
}

export function searchRoutes(routes: ChainRoute[], search: string): ChainRoute[] {
  const wanted = search.trim().toLowerCase();

  return routes.filter(({ channel, chainName, chainId }) => [chainName, chainId, channelName(channel)].some(text => text?.toLowerCase().includes(wanted)));
}

export function channelName(channel: number) {
  return `channel-${channel}`;
}

/** Reads a channel from an address of the site, which may hold its number alone. */
export function parseChannel(text: string): number | undefined {
  const digits = /^(?:channel-)?(\d{1,9})$/.exec(text)?.[1];
  return digits === undefined ? undefined : Number(digits);
}

export function transferOutcomeLabel({ outcome, datetime }: Pick<ChainTransfer, "outcome" | "datetime">, now: number) {
  switch (outcome) {
    case "received":
      return "Arrived";
    case "refused":
      return "Refused";
    case "timed_out":
      return "Timed out";
    default:
      return now - Date.parse(datetime) > LATE_AFTER_MS ? "Late" : "On its way";
  }
}

/** The other chain writes its own side of a transfer, which can be any text, so only the side on Akash may be shown as an account. */
export function isAkashSide(direction: TransferDirection, side: "sender" | "receiver", address: string) {
  return side === (direction === "in" ? "receiver" : "sender") && /^akash1[0-9a-z]{38,}$/.test(address);
}
