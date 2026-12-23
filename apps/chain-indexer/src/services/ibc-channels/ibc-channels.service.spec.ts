import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { Token, TokenList } from "@src/http-schemas/tokens.schema";
import type { IbcChannelRow, IbcChannelsRepository, IbcTraffic, LastIbcTransfer } from "@src/services/ibc-channels/ibc-channels.repository";
import { IbcChannelsService } from "@src/services/ibc-channels/ibc-channels.service";
import type { TokensService } from "@src/services/tokens/tokens.service";

const NOW = new Date("2026-12-22T12:00:00.000Z");
const CHECKED_AT = new Date("2026-12-22T11:45:00.000Z");
const QUIET = { transfers: 0, arrived: 0, failed: 0, valueUsd: 0, withoutPrice: 0 };

describe(IbcChannelsService.name, () => {
  it("lists each channel with its chain, and names the chain only when it is proven", async () => {
    const { service } = setup({ channels: [osmosis(), { ...osmosis(), channel: 999, client: "07-tendermint-999" }] });

    const list = await service.list(NOW);

    expect(list?.checkedAt).toBe(CHECKED_AT.toISOString());
    expect(list?.channels.map(({ channel, chainId, chainName }) => [channel, chainId, chainName])).toEqual([
      [9, "osmosis-1", "Osmosis"],
      [999, "osmosis-1", null]
    ]);
    expect(list?.channels[0]).toEqual({
      channel: 9,
      state: "open",
      counterpartyChannel: "channel-1",
      client: "07-tendermint-18",
      chainId: "osmosis-1",
      chainName: "Osmosis",
      clientStatus: "active",
      waiting: 0,
      arrivals: { lastTransferAt: null, day: QUIET, week: QUIET, month: QUIET },
      departures: { lastTransferAt: null, day: QUIET, week: QUIET, month: QUIET }
    });
  });

  it("asks for the traffic of the last 1, 7 and 30 days", async () => {
    const { service, repository, tokens } = setup({ channels: [osmosis()] });

    await service.list(NOW);

    expect(repository.listTraffic).toHaveBeenCalledWith([
      new Date("2026-12-21T12:00:00.000Z"),
      new Date("2026-12-15T12:00:00.000Z"),
      new Date("2026-11-22T12:00:00.000Z")
    ]);
    expect(tokens.list).toHaveBeenCalledWith(NOW);
  });

  it("adds up the tokens of a window by direction, at the price of each", async () => {
    const { service } = setup({
      channels: [osmosis()],
      tokens: [token({ denom: "uakt", decimals: 6, priceUsd: 0.5 }), token({ denom: "uact", decimals: 6, priceUsd: 1 })],
      traffic: [
        traffic({ windowIndex: 1, direction: "in", denom: "uakt", transfers: 3, failed: 1, received: 2, receivedAmount: "4000000" }),
        traffic({ windowIndex: 1, direction: "in", denom: "uact", transfers: 2, failed: 1, received: 1, receivedAmount: "1500000" }),
        traffic({ windowIndex: 2, direction: "out", denom: "uakt", transfers: 1, received: 1, receivedAmount: "2000000" })
      ]
    });

    const [{ arrivals, departures }] = (await service.list(NOW))?.channels ?? [];

    expect(arrivals).toMatchObject({ day: QUIET, week: { transfers: 5, arrived: 3, failed: 2, valueUsd: 3.5, withoutPrice: 0 }, month: QUIET });
    expect(departures).toMatchObject({ day: QUIET, week: QUIET, month: { transfers: 1, arrived: 1, failed: 0, valueUsd: 1, withoutPrice: 0 } });
  });

  it("counts what arrived without a price apart from the value", async () => {
    const { service } = setup({
      channels: [osmosis()],
      tokens: [token({ denom: "ibc/A", decimals: 6, priceUsd: null }), token({ denom: "ibc/B", decimals: null, priceUsd: 2 })],
      traffic: [
        traffic({ denom: "ibc/A", transfers: 3, failed: 1, received: 2, receivedAmount: "5" }),
        traffic({ denom: "ibc/B", transfers: 1, received: 1, receivedAmount: "5" }),
        traffic({ denom: "ibc/unknown", transfers: 1, received: 1, receivedAmount: "5" })
      ]
    });

    const list = await service.list(NOW);

    expect(list?.channels[0].arrivals.day).toEqual({ transfers: 5, arrived: 4, failed: 1, valueUsd: 0, withoutPrice: 4 });
  });

  it("tells when each direction was last used and how many departures wait", async () => {
    const { service } = setup({
      channels: [osmosis()],
      lastTransfers: [
        { channel: 9, direction: "in", time: new Date("2026-12-22T10:00:00.000Z") },
        { channel: 9, direction: "out", time: new Date("2026-12-20T10:00:00.000Z") },
        { channel: 10, direction: "out", time: NOW }
      ],
      waiting: new Map([[9, 2]])
    });

    const list = await service.list(NOW);

    expect(list?.channels[0]).toMatchObject({
      waiting: 2,
      arrivals: { lastTransferAt: "2026-12-22T10:00:00.000Z" },
      departures: { lastTransferAt: "2026-12-20T10:00:00.000Z" }
    });
  });

  it("still lists the channels before the tokens are known", async () => {
    const { service } = setup({ channels: [osmosis()], tokens: null, traffic: [traffic({ denom: "uakt", transfers: 1, received: 1, receivedAmount: "5" })] });

    const list = await service.list(NOW);

    expect(list?.channels[0].arrivals.day).toEqual({ transfers: 1, arrived: 1, failed: 0, valueUsd: 0, withoutPrice: 1 });
  });

  it("has nothing to list before the channels were read", async () => {
    const { service } = setup({ channels: [] });

    expect(await service.list(NOW)).toBeNull();
  });

  function setup(input: {
    channels: IbcChannelRow[];
    tokens?: Token[] | null;
    traffic?: IbcTraffic[];
    lastTransfers?: LastIbcTransfer[];
    waiting?: Map<number, number>;
  }) {
    const repository = mock<IbcChannelsRepository>();
    repository.list.mockResolvedValue(input.channels);
    repository.listTraffic.mockResolvedValue(input.traffic ?? []);
    repository.listLastTransfers.mockResolvedValue(input.lastTransfers ?? []);
    repository.countWaiting.mockResolvedValue(input.waiting ?? new Map());
    const tokens = mock<TokensService>();
    tokens.list.mockResolvedValue(input.tokens === null ? null : mock<TokenList>({ tokens: input.tokens ?? [] }));

    return { service: new IbcChannelsService(repository, tokens), repository, tokens };
  }

  function osmosis(): IbcChannelRow {
    return {
      channel: 9,
      state: "open",
      counterpartyChannel: "channel-1",
      client: "07-tendermint-18",
      chainId: "osmosis-1",
      clientStatus: "active",
      checkedAt: CHECKED_AT
    };
  }

  function traffic(overrides: Partial<IbcTraffic>): IbcTraffic {
    return { windowIndex: 0, channel: 9, direction: "in", denom: "uakt", transfers: 0, failed: 0, received: 0, receivedAmount: "0", ...overrides };
  }

  function token(overrides: Partial<Token>): Token {
    return {
      denom: "uakt",
      path: null,
      symbol: null,
      name: null,
      decimals: null,
      route: [],
      supply: "0",
      communityPool: "0",
      holders: null,
      priceUsd: null,
      ...overrides
    };
  }
});
