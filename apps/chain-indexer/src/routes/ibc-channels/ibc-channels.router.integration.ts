import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { createApp } from "@src/app";
import { Blocks, IbcChannels, IbcTransfers, NetworkInfo, Tokens } from "@src/db/schema";
import type { IbcChannelList } from "@src/http-schemas/ibc-channels.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { IbcChannelsRepository } from "@src/services/ibc-channels/ibc-channels.repository";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const QUIET = { transfers: 0, arrived: 0, failed: 0, valueUsd: 0, withoutPrice: 0 };

describe("ibc channels router", () => {
  it("lists the channels with their traffic by window and direction", async () => {
    const { get, timeOf } = await setup({
      channels: [9, 17],
      blocks: { 1: 40 * DAY_MS, 2: 20 * DAY_MS, 3: 3 * DAY_MS, 4: 2 * HOUR_MS },
      transfers: [
        { direction: "in", height: 1 },
        { direction: "in", height: 2, amount: "2000000" },
        { direction: "in", height: 3, outcome: "refused" },
        { direction: "in", height: 4, amount: "1000000" },
        { direction: "in", height: 4, amount: "3", denom: "ibc/A" },
        { direction: "out", height: 3, outcome: "timed_out" },
        { direction: "out", height: 3, outcome: null },
        { direction: "out", height: 1, outcome: null }
      ]
    });

    const { status, body } = await get();

    expect(status).toBe(200);
    const [osmosis, idle] = body.data.channels;
    expect(osmosis).toMatchObject({
      channel: 9,
      chainName: "Osmosis",
      waiting: 2,
      arrivals: {
        lastTransferAt: timeOf(4),
        day: { transfers: 2, arrived: 2, failed: 0, valueUsd: 1, withoutPrice: 1 },
        week: { transfers: 3, arrived: 2, failed: 1, valueUsd: 1, withoutPrice: 1 },
        month: { transfers: 4, arrived: 3, failed: 1, valueUsd: 3, withoutPrice: 1 }
      },
      departures: {
        lastTransferAt: timeOf(3),
        day: QUIET,
        week: { transfers: 2, arrived: 0, failed: 1, valueUsd: 0, withoutPrice: 0 },
        month: { transfers: 2, arrived: 0, failed: 1, valueUsd: 0, withoutPrice: 0 }
      }
    });
    expect(idle).toMatchObject({
      channel: 17,
      waiting: 0,
      arrivals: { lastTransferAt: null, day: QUIET, week: QUIET, month: QUIET },
      departures: { lastTransferAt: null, day: QUIET, week: QUIET, month: QUIET }
    });
  });

  it("has no traffic when no block is recent enough", async () => {
    const { get } = await setup({ channels: [9], blocks: { 1: 40 * DAY_MS }, transfers: [{ direction: "in", height: 1 }] });

    expect((await get()).body.data.channels[0].arrivals.month).toEqual(QUIET);
  });

  it("replaces the channels on the next run, and keeps them when the chain lists none", async () => {
    const { get, repository } = await setup({ channels: [9, 17], blocks: {}, transfers: [] });

    await repository.save([channelRow(26)]);
    await repository.save([]);

    expect((await get()).body.data.channels.map(({ channel }) => channel)).toEqual([26]);
  });

  it("has no channels before they were read", async () => {
    const { get } = await setup({ channels: [], blocks: {}, transfers: [] });

    expect((await get()).status).toBe(404);
  });

  async function setup(input: {
    channels: number[];
    blocks: Record<number, number>;
    transfers: Array<{ direction: "in" | "out"; height: number; amount?: string; denom?: string; outcome?: "received" | "refused" | "timed_out" | null }>;
  }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [IbcTransfers, IbcChannels, Blocks, NetworkInfo, Tokens]) await db.delete(table);

    const now = Date.now();
    const timeOf = (height: number) => new Date(now - input.blocks[height]).toISOString();
    const heights = Object.keys(input.blocks).map(Number);
    if (heights.length > 0) {
      await db
        .insert(Blocks)
        .values(heights.map(height => ({ height, datetime: new Date(timeOf(height)), hash: Buffer.from([height]), proposerAddress: "", txCount: 0 })));
    }
    if (input.transfers.length > 0) {
      await db.insert(IbcTransfers).values(
        input.transfers.map(({ outcome = "received", amount = "1000000", denom = "uakt", ...transfer }, index) => ({
          ...transfer,
          channel: 9,
          sequence: index,
          txIndex: 0,
          denom,
          amount,
          outcome,
          sender: "osmo1a",
          receiver: "akash1b"
        }))
      );
    }
    await db.insert(Tokens).values({ denom: "uakt", holderCount: 1, priceUsd: "1", pricedAt: new Date(now) });
    await db.insert(NetworkInfo).values({
      id: 1,
      height: 12,
      time: new Date(now),
      supply: [{ denom: "uakt", amount: "75" }],
      bondDenom: "uakt",
      bondedTokens: "0",
      notBondedTokens: "0",
      inflation: "0",
      annualProvisions: "0",
      communityPool: [],
      params: {},
      updatedAt: new Date(now)
    });

    const repository = container.resolve(IbcChannelsRepository);
    await repository.save(input.channels.map(channelRow));

    const app = createApp("api");
    return {
      repository,
      timeOf,
      get: async () => {
        const response = await app.request("/v1/ibc-channels");
        return { status: response.status, body: (await response.json()) as { data: IbcChannelList } };
      }
    };
  }

  function channelRow(channel: number) {
    return {
      channel,
      state: "open" as const,
      counterpartyChannel: "channel-1",
      client: "07-tendermint-18",
      chainId: "osmosis-1",
      clientStatus: "active" as const
    };
  }
});
