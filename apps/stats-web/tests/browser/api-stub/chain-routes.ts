import { historyDays } from "./history-days";
import { ATOM_DENOM } from "./tokens";

import type { ChainRoute, ChainTransfer, ChainTransferDaysPoint, Relayer, RouteTraffic } from "@/services/explorer-api/explorer-api.service";

export const ACCOUNT = `akash1${"qx".repeat(19)}`;
export const RELAYER = "akash1relayerrelayerrelayerrelayerrelayer0";
export const LATE_CHANNEL = 26;
export const EXPIRED_CHANNEL = 77;

const LATEST_TRANSFER_TIME = Date.UTC(2026, 11, 22, 18, 0);
const MINUTE_MS = 60_000;
const TRANSFERS_ON_OSMOSIS = 30;
const EXPIRED_ROUTE_COUNT = 30;

const ROUTES: ChainRoute[] = [
  routeOf({
    channel: 37,
    chainName: "Kava",
    chainId: "kava_2222-10",
    counterpartyChannel: "channel-5",
    client: "07-tendermint-91",
    arrivals: directionOf("2026-12-22T06:00:00.000Z", { week: arrived(2, 0, 2), month: arrived(3, 0, 2) }),
    departures: directionOf(null, {})
  }),
  routeOf({
    channel: 9,
    chainName: "Osmosis",
    chainId: "osmosis-1",
    client: "07-tendermint-18",
    arrivals: directionOf("2026-12-22T18:00:00.000Z", {
      day: arrived(20, 2500.5),
      week: arrived(150, 12_000),
      month: { ...arrived(1500, 354_000), failed: 4, transfers: 1504 }
    }),
    departures: directionOf("2026-12-22T17:59:00.000Z", { day: arrived(10, 900), week: arrived(70, 4000), month: arrived(1200, 315_000) })
  }),
  routeOf({
    channel: LATE_CHANNEL,
    chainName: "Osmosis",
    chainId: "osmosis-1",
    client: "07-tendermint-18",
    waiting: 1,
    departures: directionOf("2026-12-19T22:00:00.000Z", { month: { ...arrived(0, 0), transfers: 2, failed: 1 } })
  }),
  routeOf({ channel: 40, chainName: "Cronos", chainId: "cronosmainnet_25-1", client: "07-tendermint-95" }),
  routeOf({ channel: 72, chainId: "arkh", state: "opening", counterpartyChannel: null, clientStatus: null, client: "07-tendermint-134" }),
  ...Array.from({ length: EXPIRED_ROUTE_COUNT }, (_, index) =>
    routeOf({
      channel: EXPIRED_CHANNEL + index,
      chainId: index === 0 ? "osmosis-1" : `lost-${index}`,
      client: `07-tendermint-${300 + index}`,
      clientStatus: "expired"
    })
  )
];

const TRANSFERS: ChainTransfer[] = [
  ...Array.from({ length: TRANSFERS_ON_OSMOSIS }, (_, index) =>
    transferOf({
      direction: index % 2 === 0 ? "in" : "out",
      channel: 9,
      sequence: 5000 - index,
      datetime: new Date(LATEST_TRANSFER_TIME - index * MINUTE_MS).toISOString(),
      amount: String((index + 1) * 1_000_000)
    })
  ),
  transferOf({ direction: "in", channel: 37, sequence: 8, denom: ATOM_DENOM, amount: "2500000", sender: ACCOUNT, datetime: "2026-12-22T06:00:00.000Z" }),
  transferOf({ direction: "in", channel: 9, sequence: 7, outcome: "refused", receiver: "not an address", datetime: "2026-12-21T06:00:00.000Z" }),
  transferOf({ direction: "out", channel: LATE_CHANNEL, sequence: 10, outcome: null, relayer: null, settledAt: null, datetime: "2026-12-19T22:00:00.000Z" }),
  transferOf({ direction: "out", channel: LATE_CHANNEL, sequence: 9, outcome: "timed_out", datetime: "2026-12-19T21:00:00.000Z" })
];

const RELAYERS: Relayer[] = [
  { address: RELAYER, arrivals: 907, departures: 765, channels: [9, 26, 37], lastActiveAt: "2026-12-22T18:00:00.000Z" },
  { address: ACCOUNT, arrivals: 3, departures: 0, channels: [37], lastActiveAt: "2026-12-20T18:00:00.000Z" }
];

export const CHAIN_ROUTE_RESPONSES = {
  "/explorer/v1/ibc-channels": { data: { checkedAt: "2026-12-22T17:45:00.000Z", channels: ROUTES } },
  "/explorer/v1/ibc-transfers": listTransfers,
  "/explorer/v1/ibc-transfer-days": listTransferDays,
  "/explorer/v1/ibc-relayers": listRelayers
};

function listTransfers(searchParams: URLSearchParams): { data: ChainTransfer[]; nextCursor: string | null } {
  const [channel, direction, outcome] = ["channel", "direction", "outcome"].map(name => searchParams.get(name));
  const start = Number(searchParams.get("before") ?? 0);
  const end = start + Number(searchParams.get("limit"));
  const matching = TRANSFERS.filter(
    transfer =>
      (channel === null || transfer.channel === Number(channel)) &&
      (direction === null || transfer.direction === direction) &&
      (outcome === null || (transfer.outcome ?? "waiting") === outcome)
  );

  return { data: matching.slice(start, end), nextCursor: matching.length > end ? String(end) : null };
}

function listTransferDays(searchParams: URLSearchParams): { data: { startsOn: string; points: ChainTransferDaysPoint[] } } {
  const factor = searchParams.get("channel") === null ? 1 : 2;

  return {
    data: {
      startsOn: "2021-03-08",
      points: historyDays(searchParams).map(({ day, daysAgo }) => ({
        day,
        dayCount: 2,
        arrivals: (80 + daysAgo) / factor,
        departures: (40 + daysAgo) / factor,
        failed: 4
      }))
    }
  };
}

function listRelayers(searchParams: URLSearchParams): { data: Relayer[] } {
  if (searchParams.get("days") === "1") return { data: [] };

  const channel = searchParams.get("channel");
  return { data: RELAYERS.filter(({ channels }) => channel === null || channels.includes(Number(channel))) };
}

function routeOf(input: Partial<ChainRoute>): ChainRoute {
  return {
    channel: 0,
    state: "open",
    chainId: null,
    chainName: null,
    counterpartyChannel: "channel-1",
    client: "07-tendermint-0",
    clientStatus: "active",
    waiting: 0,
    arrivals: directionOf(null, {}),
    departures: directionOf(null, {}),
    ...input
  };
}

function directionOf(lastTransferAt: string | null, windows: { day?: RouteTraffic; week?: RouteTraffic; month?: RouteTraffic }): ChainRoute["arrivals"] {
  return { lastTransferAt, day: arrived(0, 0), week: arrived(0, 0), month: arrived(0, 0), ...windows };
}

function arrived(transfers: number, valueUsd: number, withoutPrice = 0): RouteTraffic {
  return { transfers, arrived: transfers, failed: 0, valueUsd, withoutPrice };
}

function transferOf(input: Partial<ChainTransfer> & Pick<ChainTransfer, "direction" | "datetime">): ChainTransfer {
  const [sender, receiver] = input.direction === "in" ? ["osmo1abroadabroad", ACCOUNT] : [ACCOUNT, "osmo1abroadabroad"];

  return {
    channel: 9,
    sequence: 1,
    height: 30_000_000,
    txHash: "AB".repeat(32),
    denom: "uakt",
    amount: "1000000",
    sender,
    receiver,
    outcome: "received",
    settledAt: input.datetime,
    relayer: RELAYER,
    ...input
  };
}
