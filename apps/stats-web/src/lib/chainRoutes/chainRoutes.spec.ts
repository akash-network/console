import { describe, expect, it } from "vitest";

import {
  chainLabel,
  channelName,
  isAkashSide,
  isUsable,
  lastUsedAt,
  parseChannel,
  searchRoutes,
  sortRoutes,
  sumTraffic,
  toRouteStatus,
  transferOutcomeLabel
} from "./chainRoutes";

import type { ChainRoute, RouteTraffic } from "@/services/explorer-api/explorer-api.service";

const AKASH_ADDRESS = `akash1${"q".repeat(38)}`;

describe("chainRoutes", () => {
  describe(toRouteStatus.name, () => {
    it.each([
      ["working", { monthlyArrivals: 1 }],
      ["working", { monthlyDepartures: 1 }],
      ["failing", { monthlyDepartures: 2, arrived: 0 }],
      ["idle", {}],
      ["expired", { clientStatus: "expired", monthlyArrivals: 1 }],
      ["frozen", { clientStatus: "frozen" }],
      ["unknown", { clientStatus: "unknown", monthlyArrivals: 1 }],
      ["unknown", { clientStatus: null }],
      ["closed", { state: "closed", clientStatus: "active" }],
      ["unfinished", { state: "opening", clientStatus: null }]
    ] as const)("is %s for %j", (status, input) => {
      expect(toRouteStatus(route(input))).toBe(status);
    });
  });

  it("can use every route that is open and followed", () => {
    expect(isUsable(route({ monthlyArrivals: 1 }))).toBe(true);
    expect(isUsable(route({}))).toBe(true);
    expect(isUsable(route({ monthlyArrivals: 1, arrived: 0 }))).toBe(true);
    expect(isUsable(route({ clientStatus: "expired" }))).toBe(false);
  });

  it("puts the busiest route first, then the one used last, then the oldest", () => {
    const routes = [
      route({ channel: 5 }),
      route({ channel: 4 }),
      route({ channel: 3, lastArrivalAt: "2025-01-01T00:00:00.000Z" }),
      route({ channel: 2, lastDepartureAt: "2026-01-01T00:00:00.000Z" }),
      route({ channel: 1, monthlyArrivals: 1, monthlyDepartures: 1 }),
      route({ channel: 0, monthlyDepartures: 3 })
    ];

    expect(sortRoutes(routes).map(({ channel }) => channel)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("was last used by the latest transfer in either direction", () => {
    const early = "2025-01-01T00:00:00.000Z";
    const late = "2026-01-01T00:00:00.000Z";

    expect(lastUsedAt(route({ lastArrivalAt: early, lastDepartureAt: late }))).toBe(Date.parse(late));
    expect(lastUsedAt(route({ lastArrivalAt: early }))).toBe(Date.parse(early));
    expect(lastUsedAt(route({}))).toBeUndefined();
  });

  it("adds up traffic", () => {
    expect(
      sumTraffic([
        { transfers: 5, arrived: 3, failed: 2, valueUsd: 1.5, withoutPrice: 1 },
        { transfers: 3, arrived: 1, failed: 1, valueUsd: 2, withoutPrice: 4 }
      ])
    ).toEqual({ transfers: 8, arrived: 4, failed: 3, valueUsd: 3.5, withoutPrice: 5 });
    expect(sumTraffic([])).toEqual(quiet());
  });

  it("calls a chain by its proven name, else by the id it gives itself", () => {
    expect(chainLabel({ chainName: "Osmosis", chainId: "osmosis-1" })).toBe("Osmosis");
    expect(chainLabel({ chainName: null, chainId: "osmosis-1" })).toBe("osmosis-1");
    expect(chainLabel({ chainName: null, chainId: null })).toBe("Unknown chain");
  });

  it("finds routes by the name, id or channel of the chain", () => {
    const routes = [
      route({ channel: 9 }),
      route({ channel: 37, chainName: "Kava", chainId: "kava_2222-10" }),
      route({ channel: 77, chainName: null, chainId: null })
    ];
    const find = (search: string) => searchRoutes(routes, search).map(({ channel }) => channel);

    expect(find(" KAVA ")).toEqual([37]);
    expect(find("osmosis-1")).toEqual([9]);
    expect(find("channel-7")).toEqual([77]);
    expect(find("")).toEqual([9, 37, 77]);
    expect(find("no such chain")).toEqual([]);
  });

  it("reads a channel from its name or its number", () => {
    expect(parseChannel("9")).toBe(9);
    expect(parseChannel(channelName(145))).toBe(145);
    expect(["", "x9", "9x", "channel-", "-1", "1234567890"].map(parseChannel)).toEqual(Array(6).fill(undefined));
  });

  it.each([
    ["received", 0, "Arrived"],
    ["refused", 0, "Refused"],
    ["timed_out", 0, "Timed out"],
    [null, 60 * 60 * 1000, "On its way"],
    [null, 60 * 60 * 1000 + 1, "Late"]
  ] as const)("tells how a transfer with outcome %s after %i ms goes", (outcome, age, label) => {
    const datetime = "2026-12-22T00:00:00.000Z";

    expect(transferOutcomeLabel({ outcome, datetime }, Date.parse(datetime) + age)).toBe(label);
  });

  it("only takes the side on Akash for an account, and only when it is one", () => {
    expect(isAkashSide("in", "receiver", AKASH_ADDRESS)).toBe(true);
    expect(isAkashSide("in", "sender", AKASH_ADDRESS)).toBe(false);
    expect(isAkashSide("out", "sender", AKASH_ADDRESS)).toBe(true);
    expect(isAkashSide("out", "receiver", AKASH_ADDRESS)).toBe(false);
    expect(isAkashSide("in", "receiver", `x${AKASH_ADDRESS}`)).toBe(false);
    expect(isAkashSide("in", "receiver", `${AKASH_ADDRESS}/memo`)).toBe(false);
    expect(isAkashSide("in", "receiver", "akash1short")).toBe(false);
  });

  function route(
    input: Partial<Pick<ChainRoute, "channel" | "state" | "clientStatus" | "chainName" | "chainId">> & {
      monthlyArrivals?: number;
      monthlyDepartures?: number;
      arrived?: number;
      lastArrivalAt?: string;
      lastDepartureAt?: string;
    }
  ): ChainRoute {
    const { monthlyArrivals = 0, monthlyDepartures = 0, arrived, lastArrivalAt = null, lastDepartureAt = null, ...overrides } = input;

    return {
      channel: 9,
      state: "open",
      chainId: "osmosis-1",
      chainName: "Osmosis",
      counterpartyChannel: "channel-1",
      client: "07-tendermint-18",
      clientStatus: "active",
      waiting: 0,
      arrivals: {
        lastTransferAt: lastArrivalAt,
        day: quiet(),
        week: quiet(),
        month: { ...quiet(), transfers: monthlyArrivals, arrived: arrived ?? monthlyArrivals }
      },
      departures: {
        lastTransferAt: lastDepartureAt,
        day: quiet(),
        week: quiet(),
        month: { ...quiet(), transfers: monthlyDepartures, arrived: arrived ?? monthlyDepartures }
      },
      ...overrides
    };
  }

  function quiet(): RouteTraffic {
    return { transfers: 0, arrived: 0, failed: 0, valueUsd: 0, withoutPrice: 0 };
  }
});
