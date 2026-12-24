import { fromHex, toBase64 } from "@cosmjs/encoding";
import { State } from "cosmjs-types/ibc/core/channel/v1/channel";
import {
  QueryChannelsResponse,
  QueryNextSequenceSendRequest,
  QueryNextSequenceSendResponse,
  QueryPacketCommitmentsRequest,
  QueryPacketCommitmentsResponse
} from "cosmjs-types/ibc/core/channel/v1/query";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Blocks, IbcTransfers, IndexerState } from "@src/db/schema";
import { CHANNELS_PATH } from "@src/ibc/ibc-channels-query";
import { NEXT_SEQUENCE_SEND_PATH } from "@src/ibc/ibc-packets-query";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import { TransfersCheck } from "@src/jobs/explorer-check/transfers.check";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcAbciQueryResult } from "@src/rpc/rpc-types";

const FOLDED_HEIGHT = 5_000;

type Transfer = Pick<typeof IbcTransfers.$inferInsert, "direction" | "channel" | "sequence" | "outcome">;
type ChainChannels = Record<number, { sent: number; waiting?: number[] }>;

const TRANSFERS: Transfer[] = [
  { direction: "out", channel: 9, sequence: 1, outcome: "received" },
  { direction: "out", channel: 9, sequence: 2, outcome: null },
  { direction: "in", channel: 9, sequence: 1, outcome: "received" },
  { direction: "in", channel: 17, sequence: 1, outcome: "received" }
];

describe(TransfersCheck.name, () => {
  it("compares what left over each channel, and what still waits, at the height the transfers reached", async () => {
    const { check, rpc, signal } = await setup({ index: TRANSFERS, chain: { 9: { sent: 2, waiting: [2] }, 17: { sent: 0 } } });

    expect(await check.run(signal)).toEqual({ status: "compared", height: FOLDED_HEIGHT, compared: 2, differences: [] });
    expect(new Set(rpc.abciQuery.mock.calls.map(([, , height]) => height))).toEqual(new Set([FOLDED_HEIGHT]));
  });

  it("finds a transfer the index misses, one it thinks still waits and one it thinks has ended", async () => {
    const { check, signal } = await setup({ index: TRANSFERS, chain: { 9: { sent: 3, waiting: [1] }, 17: { sent: 0 } } });

    expect(await check.run(signal)).toMatchObject({
      differences: [
        { subject: "channel-9", field: "sent", chain: "3", index: "2" },
        { subject: "channel-9", field: "transfer 1", chain: "waiting", index: null },
        { subject: "channel-9", field: "transfer 2", chain: null, index: "waiting" }
      ]
    });
  });

  it("finds that nothing was stored for a channel that has sent transfers", async () => {
    const { check, signal } = await setup({ index: TRANSFERS, chain: { 9: { sent: 2, waiting: [2] }, 26: { sent: 10, waiting: [10] } } });

    expect(await check.run(signal)).toMatchObject({
      differences: [
        { subject: "channel-26", field: "sent", chain: "10", index: "0" },
        { subject: "channel-26", field: "transfer 10", chain: "waiting", index: null }
      ]
    });
  });

  it("waits while the first run of the transfers job catches up", async () => {
    const farBehind = await setup({ index: TRANSFERS, chain: {}, syncedTo: FOLDED_HEIGHT + 10_001 });
    expect(await farBehind.check.run(farBehind.signal)).toEqual({ status: "skipped", reason: "incomplete-history" });
    expect(farBehind.rpc.abciQuery).not.toHaveBeenCalled();

    const closeBehind = await setup({ index: [], chain: {}, syncedTo: FOLDED_HEIGHT + 10_000 });
    expect(await closeBehind.check.run(closeBehind.signal)).toMatchObject({ status: "compared" });
  });

  it("has nothing to compare on an index that does not start at the first block", async () => {
    const { check, signal } = await setup({ index: [], chain: {}, firstBlock: 2 });

    expect(await check.run(signal)).toEqual({ status: "skipped", reason: "incomplete-history" });
  });

  async function setup(input: { index: Transfer[]; chain: ChainChannels; syncedTo?: number; firstBlock?: number }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(IbcTransfers);
    await db.delete(Blocks);

    await db.insert(IndexerState).values([
      { stream: "ibc-transfers", lastHeight: FOLDED_HEIGHT, updatedAt: new Date() },
      { stream: "sync", lastHeight: input.syncedTo ?? FOLDED_HEIGHT + 10, updatedAt: new Date() }
    ]);
    await db.insert(Blocks).values({ height: input.firstBlock ?? 1, datetime: new Date(), hash: Buffer.from("aa", "hex"), proposerAddress: "AA", txCount: 0 });
    if (input.index.length > 0) {
      await db
        .insert(IbcTransfers)
        .values(input.index.map(transfer => ({ ...transfer, height: 100, txIndex: 0, denom: "uakt", amount: "1", sender: "akash1a", receiver: "osmo1b" })));
    }

    const rpc = mock<RpcClientPool>();
    rpc.abciQuery.mockImplementation(async (path, request) => mock<RpcAbciQueryResult["response"]>({ value: toBase64(answer(input.chain, path, request)) }));

    return { check: new TransfersCheck(db, new ChainStateReader(rpc, mock<LoggerService>())), rpc, signal: new AbortController().signal };
  }
});

function answer(chain: ChainChannels, path: string, request: string): Uint8Array {
  if (path === CHANNELS_PATH) {
    const channels = Object.keys(chain).map(channel => ({
      portId: "transfer",
      channelId: `channel-${channel}`,
      state: State.STATE_OPEN,
      counterparty: { portId: "transfer", channelId: "channel-1" },
      connectionHops: ["connection-1"]
    }));
    return QueryChannelsResponse.encode(QueryChannelsResponse.fromPartial({ channels })).finish();
  }
  if (path === NEXT_SEQUENCE_SEND_PATH) {
    const { channelId } = QueryNextSequenceSendRequest.decode(fromHex(request));
    return QueryNextSequenceSendResponse.encode(
      QueryNextSequenceSendResponse.fromPartial({ nextSequenceSend: BigInt(chain[numberOf(channelId)].sent + 1) })
    ).finish();
  }
  const { channelId } = QueryPacketCommitmentsRequest.decode(fromHex(request));
  const commitments = (chain[numberOf(channelId)].waiting ?? []).map(sequence => ({ portId: "transfer", channelId, sequence: BigInt(sequence) }));
  return QueryPacketCommitmentsResponse.encode(QueryPacketCommitmentsResponse.fromPartial({ commitments })).finish();
}

function numberOf(channelId: string): number {
  return Number(channelId.replace("channel-", ""));
}
