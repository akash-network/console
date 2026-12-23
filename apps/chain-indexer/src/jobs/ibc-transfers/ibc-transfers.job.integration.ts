import { asc, eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { BlockEvents, Blocks, EventTypes, IbcTransfers, IndexerState, NetworkState, Transactions } from "@src/db/schema";
import { encodeEventLog } from "@src/events/event-log-codec";
import type { ExplorerEvent } from "@src/events/explorer-events";
import { IBC_TRANSFERS_STREAM, IbcTransfersJob } from "@src/jobs/ibc-transfers/ibc-transfers.job";
import { replayStream } from "@src/pipeline/modules";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

const OUT = { denom: "uakt", amount: "25", sender: "akash1a", receiver: "osmo1b" };
const RETURNING = { denom: "transfer/channel-1/uakt", amount: "7", sender: "osmo1b", receiver: "akash1a" };

describe(IbcTransfersJob.name, () => {
  it("keeps each transfer with its outcome and who relayed it", async () => {
    const { run, readTransfers, readFoldedHeight, logger } = await setup({
      aggregatedHeight: 9,
      blocks: {
        2: [send(5)],
        3: [arrival(8)],
        4: [send(6)],
        6: [confirmation(5)],
        7: [timeout(6)],
        9: [send(7)]
      }
    });

    await run();

    expect(await readTransfers()).toEqual([
      { direction: "in", sequence: 8, height: 3, denom: "uakt", amount: "7", outcome: "received", settledHeight: 3, relayer: "akash1signer3" },
      { direction: "out", sequence: 5, height: 2, denom: "uakt", amount: "25", outcome: "received", settledHeight: 6, relayer: "akash1signer6" },
      { direction: "out", sequence: 6, height: 4, denom: "uakt", amount: "25", outcome: "timed_out", settledHeight: 7, relayer: "akash1signer7" },
      { direction: "out", sequence: 7, height: 9, denom: "uakt", amount: "25", outcome: null, settledHeight: null, relayer: null }
    ]);
    expect(await readFoldedHeight()).toBe(9);
    expect(logger.info).toHaveBeenCalledWith({ event: "IBC_TRANSFERS_FOLDED", fromHeight: 0, toHeight: 9, transfers: 4 });
  });

  it("takes the account a transaction names as its payer for the relayer", async () => {
    const { run, readTransfers } = await setup({ aggregatedHeight: 9, blocks: { 3: [arrival(8)] }, feePayer: "akash1payer" });

    await run();

    expect(await readTransfers()).toEqual([expect.objectContaining({ sequence: 8, relayer: "akash1payer" })]);
  });

  it("settles a transfer that started in an earlier batch, and only once", async () => {
    const { run, readTransfers } = await setup({
      aggregatedHeight: 9,
      blocks: { 2: [send(5)], 4: [confirmation(5)], 5: [timeout(5)], 9: [timeout(5)] }
    });

    await run(3);

    expect(await readTransfers()).toEqual([expect.objectContaining({ sequence: 5, outcome: "received", settledHeight: 4 })]);
  });

  it("keeps the first of two outcomes in one batch", async () => {
    const { run, readTransfers } = await setup({
      aggregatedHeight: 9,
      blocks: { 2: [send(5)], 4: [confirmation(5)], 5: [timeout(5)] }
    });

    await run();

    expect(await readTransfers()).toEqual([expect.objectContaining({ outcome: "received", settledHeight: 4 })]);
  });

  it("carries on from the block it reached, up to the last aggregated one", async () => {
    const { run, readTransfers, aggregateUpTo } = await setup({ aggregatedHeight: 3, blocks: { 2: [send(5)], 4: [send(6)] } });
    await run();
    expect(await readTransfers()).toHaveLength(1);

    await aggregateUpTo(4);
    await run();
    await run();

    expect((await readTransfers()).map(({ sequence }) => sequence)).toEqual([5, 6]);
  });

  it("does nothing on a chain without transfers", async () => {
    const { run, readTransfers, readFoldedHeight } = await setup({ aggregatedHeight: 3, blocks: { 2: [[event("message", {})]] } });

    await run();

    expect(await readTransfers()).toEqual([]);
    expect(await readFoldedHeight()).toBe(3);
  });

  it("waits for a replay to rebuild the events", async () => {
    const { run, db, readTransfers, readFoldedHeight, logger } = await setup({ aggregatedHeight: 9, blocks: { 2: [send(5)], 8: [send(6)] } });
    await db.insert(IndexerState).values({ stream: replayStream("events"), lastHeight: 5, updatedAt: new Date() });

    await run(5);

    expect((await readTransfers()).map(({ sequence }) => sequence)).toEqual([5]);
    expect(await readFoldedHeight()).toBe(5);
    expect(logger.info).toHaveBeenCalledWith({ event: "IBC_TRANSFERS_WAITING_FOR_EVENTS", fromHeight: 0, stoppedAtHeight: 5, transfers: 1 });
  });

  it("stops before the next batch once its run is aborted", async () => {
    const { job, readFoldedHeight } = await setup({ aggregatedHeight: 9, blocks: { 2: [send(5)] } });

    await expect(job.run(AbortSignal.abort(new Error("job timed out")))).rejects.toThrow("job timed out");

    expect(await readFoldedHeight()).toBeUndefined();
  });

  it("folds nothing before the first block is aggregated", async () => {
    const { run, readTransfers } = await setup({ blocks: { 2: [send(5)] } });

    await run();

    expect(await readTransfers()).toEqual([]);
  });

  async function setup(input: { aggregatedHeight?: number; blocks: Record<number, ExplorerEvent[][]>; feePayer?: string }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [IbcTransfers, IndexerState, NetworkState, BlockEvents, EventTypes, Transactions, Blocks]) await db.delete(table);

    const heights = Array.from({ length: 9 }, (_, index) => index + 1);
    await db
      .insert(Blocks)
      .values(heights.map(height => ({ height, datetime: new Date(height * 1_000), hash: Buffer.from([height]), proposerAddress: "A", txCount: 0 })));

    const eventsByHeight = Object.entries(input.blocks).map(([height, transactions]) => ({ height: Number(height), transactions }));
    const types = [...new Set(eventsByHeight.flatMap(({ transactions }) => transactions.flat().map(({ type }) => type)))];
    const typeRows = await db
      .insert(EventTypes)
      .values(types.map(type => ({ type })))
      .returning();
    const idByType = new Map(typeRows.map(({ id, type }) => [type, id]));

    for (const { height, transactions } of eventsByHeight) {
      await db.insert(BlockEvents).values({
        height,
        typeIds: [...new Set(transactions.flat().map(({ type }) => idByType.get(type)!))],
        events: encodeEventLog({ block: [], transactions: transactions.map((events, index) => ({ index, events })) })
      });
      await db.insert(Transactions).values(
        transactions.map((_, index) => ({
          height,
          index,
          hash: Buffer.from([height, index]),
          code: 0,
          gasUsed: 1,
          gasWanted: 1,
          fee: [],
          feePayer: input.feePayer,
          signers: [`akash1signer${height}`, "akash1second"].map(address => ({ address, sequence: "1" }))
        }))
      );
    }

    const aggregateUpTo = async (height: number) => {
      await db
        .insert(NetworkState)
        .values({ id: 1, lastAggregatedHeight: height, lastAggregatedAt: new Date() })
        .onConflictDoUpdate({ target: NetworkState.id, set: { lastAggregatedHeight: height } });
    };
    if (input.aggregatedHeight !== undefined) await aggregateUpTo(input.aggregatedHeight);

    const logger = mock<LoggerService>();
    const job = new IbcTransfersJob(db, logger);

    return {
      db,
      job,
      logger,
      aggregateUpTo,
      run: (batchBlocks?: number) => job.run(new AbortController().signal, batchBlocks),
      readTransfers: async () =>
        await db
          .select({
            direction: IbcTransfers.direction,
            sequence: IbcTransfers.sequence,
            height: IbcTransfers.height,
            denom: IbcTransfers.denom,
            amount: IbcTransfers.amount,
            outcome: IbcTransfers.outcome,
            settledHeight: IbcTransfers.settledHeight,
            relayer: IbcTransfers.relayer
          })
          .from(IbcTransfers)
          .orderBy(asc(IbcTransfers.direction), asc(IbcTransfers.sequence)),
      readFoldedHeight: async () => {
        const [state] = await db.select().from(IndexerState).where(eq(IndexerState.stream, IBC_TRANSFERS_STREAM));
        return state?.lastHeight;
      }
    };
  }

  function send(sequence: number) {
    return [event("send_packet", { ...packetOf(sequence), packet_data: JSON.stringify(OUT) })];
  }

  function arrival(sequence: number) {
    const packet = {
      ...packetOf(sequence),
      packet_src_channel: "channel-1",
      packet_dst_channel: "channel-9",
      packet_data: JSON.stringify(RETURNING),
      packet_ack: JSON.stringify({ result: "AQ==" })
    };
    return [event("write_acknowledgement", packet)];
  }

  function confirmation(sequence: number) {
    return [event("acknowledge_packet", packetOf(sequence)), event("fungible_token_packet", { success: "\u0001" })];
  }

  function timeout(sequence: number) {
    return [event("timeout_packet", packetOf(sequence))];
  }

  function packetOf(sequence: number) {
    return {
      packet_sequence: String(sequence),
      packet_src_port: "transfer",
      packet_src_channel: "channel-9",
      packet_dst_port: "transfer",
      packet_dst_channel: "channel-1"
    };
  }

  function event(type: string, attributes: Record<string, string>): ExplorerEvent {
    return { index: 0, type, msgIndex: null, attributes: Object.entries(attributes) };
  }
});
