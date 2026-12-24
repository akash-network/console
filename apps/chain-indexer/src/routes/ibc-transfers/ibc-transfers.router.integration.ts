import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { createApp } from "@src/app";
import { Blocks, IbcTransfers, NetworkRollups, Transactions } from "@src/db/schema";
import type { IbcRelayer, IbcTransferHistory, IbcTransferPage } from "@src/http-schemas/ibc-transfers.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

const DAY_MS = 86_400_000;

type TransferSeed = Partial<typeof IbcTransfers.$inferInsert> & Pick<typeof IbcTransfers.$inferInsert, "direction" | "sequence" | "height">;

describe("ibc transfers router", () => {
  it("lists the latest transfers first with when each started and ended", async () => {
    const { list, timeOf } = await setup({
      transfers: [
        { direction: "out", sequence: 5, height: 2, outcome: "timed_out", settledHeight: 4, relayer: "akash1relayer" },
        { direction: "out", sequence: 6, height: 3, outcome: null, settledHeight: null }
      ]
    });

    const { data, nextCursor } = await list("");

    expect(data).toEqual([
      expect.objectContaining({ sequence: 6, height: 3, datetime: timeOf(3), txHash: "0300", outcome: null, settledAt: null, relayer: null }),
      {
        direction: "out",
        channel: 9,
        sequence: 5,
        height: 2,
        datetime: timeOf(2),
        txHash: "0200",
        denom: "uakt",
        amount: "25",
        sender: "akash1a",
        receiver: "osmo1b",
        outcome: "timed_out",
        settledAt: timeOf(4),
        relayer: "akash1relayer"
      }
    ]);
    expect(nextCursor).toBeNull();
  });

  it("pages through transfers of one transaction without losing or repeating any", async () => {
    const { list } = await setup({
      transfers: [
        { direction: "in", sequence: 1, height: 2 },
        { direction: "in", sequence: 2, height: 2 },
        { direction: "in", sequence: 2, height: 2, channel: 17 },
        { direction: "out", sequence: 2, height: 2 },
        { direction: "in", sequence: 3, height: 2, txIndex: 1 },
        { direction: "in", sequence: 4, height: 3 }
      ]
    });

    const pages: string[][] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page = await list(`limit=2${cursor && `&before=${cursor}`}`);
      pages.push(page.data.map(({ direction, channel, sequence }) => `${direction}/${channel}/${sequence}`));
      cursor = page.nextCursor;
    }

    expect(pages).toEqual([
      ["in/9/4", "in/9/3"],
      ["out/9/2", "in/17/2"],
      ["in/9/2", "in/9/1"]
    ]);
  });

  it.each([
    ["channel=17", [2]],
    ["direction=out", [5, 4, 3]],
    ["outcome=received", [2, 1]],
    ["outcome=refused", [3]],
    ["outcome=timed_out", [4]],
    ["outcome=waiting", [5]],
    ["direction=in&outcome=refused", []]
  ])("filters by %s", async (query, sequences) => {
    const { list } = await setup({
      transfers: [
        { direction: "in", sequence: 1, height: 1 },
        { direction: "in", sequence: 2, height: 2, channel: 17 },
        { direction: "out", sequence: 3, height: 3, outcome: "refused" },
        { direction: "out", sequence: 4, height: 4, outcome: "timed_out" },
        { direction: "out", sequence: 5, height: 5, outcome: null }
      ]
    });

    expect((await list(query)).data.map(({ sequence }) => sequence)).toEqual(sequences);
  });

  it.each(["limit=0", "limit=101", "before=1-2", "before=1-0-up-9-1", "channel=-1", "channel=2147483648", "direction=up", "outcome=lost"])(
    "refuses %s",
    async query => {
      const { get } = await setup({ transfers: [] });

      expect((await get(`/v1/ibc-transfers?${query}`)).status).toBe(400);
    }
  );

  it("counts the transfers of each closed day, quiet days included", async () => {
    const { listDays } = await setup({
      closes: { "2026-12-01": 1, "2026-12-02": 3, "2026-12-03": 4, "2026-12-04": 5 },
      transfers: [
        { direction: "in", sequence: 1, height: 1 },
        { direction: "in", sequence: 2, height: 2 },
        { direction: "out", sequence: 3, height: 3, outcome: "refused" },
        { direction: "out", sequence: 4, height: 5, channel: 17, outcome: "timed_out" },
        { direction: "in", sequence: 5, height: 6 }
      ]
    });

    expect(await listDays("days=3")).toEqual({
      startsOn: "2026-12-01",
      points: [
        { day: "2026-12-02", dayCount: 1, arrivals: 1, departures: 1, failed: 1 },
        { day: "2026-12-03", dayCount: 1, arrivals: 0, departures: 0, failed: 0 },
        { day: "2026-12-04", dayCount: 1, arrivals: 0, departures: 1, failed: 1 }
      ]
    });
    expect((await listDays("days=30")).points.map(({ day, arrivals }) => [day, arrivals])).toEqual([
      ["2026-12-01", 1],
      ["2026-12-02", 1],
      ["2026-12-03", 0],
      ["2026-12-04", 0]
    ]);
    expect((await listDays("days=3&channel=17")).points.map(({ departures }) => departures)).toEqual([0, 0, 1]);
  });

  it("has no days before one is closed", async () => {
    const { listDays } = await setup({ transfers: [{ direction: "in", sequence: 1, height: 1 }] });

    expect(await listDays("")).toEqual({ startsOn: null, points: [] });
  });

  it("ranks the relayers by the transfers of the period they carried", async () => {
    const { listRelayers, timeOf } = await setup({
      transfers: [
        { direction: "in", sequence: 1, height: 1, relayer: "akash1old" },
        { direction: "in", sequence: 2, height: 3, settledHeight: 3, relayer: "akash1busy" },
        { direction: "out", sequence: 3, height: 3, settledHeight: 5, relayer: "akash1busy", channel: 17 },
        { direction: "in", sequence: 4, height: 4, settledHeight: 4, relayer: "akash1busy" },
        { direction: "out", sequence: 5, height: 4, settledHeight: 4, relayer: "akash1other", outcome: "refused" },
        { direction: "out", sequence: 6, height: 4, outcome: null }
      ],
      ages: { 1: 40, 2: 35 }
    });

    expect(await listRelayers("")).toEqual([
      { address: "akash1busy", arrivals: 2, departures: 1, channels: [9, 17], lastActiveAt: timeOf(5) },
      { address: "akash1other", arrivals: 0, departures: 1, channels: [9], lastActiveAt: timeOf(4) }
    ]);
    expect((await listRelayers("limit=1")).map(({ address }) => address)).toEqual(["akash1busy"]);
    expect(await listRelayers("channel=17")).toEqual([expect.objectContaining({ address: "akash1busy", arrivals: 0, departures: 1 })]);
    expect((await listRelayers("days=90")).map(({ address }) => address)).toContain("akash1old");
  });

  async function setup(input: { transfers: TransferSeed[]; closes?: Record<string, number>; ages?: Record<number, number> }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [IbcTransfers, Transactions, Blocks, NetworkRollups]) await db.delete(table);

    const now = Date.now();
    const timeOf = (height: number) => new Date(now - (input.ages?.[height] ?? 10 - height) * DAY_MS).toISOString();
    const heights = [1, 2, 3, 4, 5, 6];
    await db
      .insert(Blocks)
      .values(heights.map(height => ({ height, datetime: new Date(timeOf(height)), hash: Buffer.from([height]), proposerAddress: "", txCount: 2 })));
    await db
      .insert(Transactions)
      .values(
        heights.flatMap(height => [0, 1].map(index => ({ height, index, hash: Buffer.from([height, index]), code: 0, gasUsed: 0, gasWanted: 0, fee: [] })))
      );
    if (input.transfers.length > 0) {
      await db.insert(IbcTransfers).values(
        input.transfers.map(transfer => ({
          channel: 9,
          txIndex: 0,
          denom: "uakt",
          amount: "25",
          sender: "akash1a",
          receiver: "osmo1b",
          outcome: "received" as const,
          settledHeight: transfer.height,
          ...transfer
        }))
      );
    }
    if (input.closes) await db.insert(NetworkRollups).values(Object.entries(input.closes).map(([date, closeHeight]) => rollup(date, closeHeight)));

    const app = createApp("api");
    const get = async (path: string) => {
      const response = await app.request(path);
      return { status: response.status, body: await response.json() };
    };
    return {
      timeOf,
      get,
      list: async (query: string) => (await get(`/v1/ibc-transfers?${query}`)).body as IbcTransferPage,
      listDays: async (query: string) => ((await get(`/v1/ibc-transfer-days?${query}`)).body as { data: IbcTransferHistory }).data,
      listRelayers: async (query: string) => ((await get(`/v1/ibc-relayers?${query}`)).body as { data: IbcRelayer[] }).data
    };
  }

  function rollup(date: string, closeHeight: number): typeof NetworkRollups.$inferInsert {
    return {
      date,
      closeHeight,
      closeAt: new Date(`${date}T23:59:59Z`),
      activeLeaseCount: 0,
      totalLeaseCount: 0,
      dailyLeaseCount: 0,
      activeProviderCount: 0,
      activeCpuUnits: 0,
      activeGpuUnits: 0,
      activeMemoryBytes: 0,
      activeEphemeralStorageBytes: 0,
      activePersistentStorageBytes: 0,
      totalUaktSpent: "0",
      totalUusdcSpent: "0",
      totalUactSpent: "0",
      dailyUaktSpent: "0",
      dailyUusdcSpent: "0",
      dailyUactSpent: "0"
    };
  }
});
