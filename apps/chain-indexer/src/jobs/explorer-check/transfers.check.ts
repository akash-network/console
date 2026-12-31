import { and, count, eq, isNull, min } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, IbcTransfers, IndexerState } from "@src/db/schema";
import { CHANNELS_PATH, decodeTransferChannels, encodeChannelsRequest } from "@src/ibc/ibc-channels-query";
import {
  decodeSentCount,
  decodeWaitingSequences,
  encodeNextSequenceSendRequest,
  encodePacketCommitmentsRequest,
  NEXT_SEQUENCE_SEND_PATH,
  PACKET_COMMITMENTS_PATH
} from "@src/ibc/ibc-packets-query";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import type { CheckedValues, CheckOutcome, ExplorerCheck } from "@src/jobs/explorer-check/explorer-check";
import { diffValues } from "@src/jobs/explorer-check/explorer-check";
import { readAtCheckpoint } from "@src/jobs/explorer-check/read-at-checkpoint";
import { IBC_TRANSFERS_STREAM } from "@src/jobs/ibc-transfers/ibc-transfers.job";
import { mapWithConcurrency } from "@src/lib/map-with-concurrency/map-with-concurrency";
import { SYNC_STREAM } from "@src/pipeline/block-committer.service";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

const FIRST_HEIGHT = 1;
/** A first run of the `ibc-transfers` job works its way up from heights public nodes no longer serve. */
const MAX_BLOCKS_BEHIND_SYNC = 10_000;
const QUERY_CONCURRENCY = 5;

/** How many transfers left over each channel since it opened, and exactly which of them still wait for an outcome. */
@singleton()
export class TransfersCheck implements ExplorerCheck {
  readonly name = "transfers";
  readonly #db: ChainDatabase;
  readonly #chain: ChainStateReader;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(ChainStateReader) chain: ChainStateReader) {
    this.#db = db;
    this.#chain = chain;
  }

  async run(signal: AbortSignal): Promise<CheckOutcome> {
    const index = await readAtCheckpoint(this.#db, { stream: IBC_TRANSFERS_STREAM }, (tx, height) => this.#readIndex(tx, height));
    if (index.status === "skipped") return index;

    const { height, rows } = index;
    if (!rows) return { status: "skipped", reason: "incomplete-history" };

    const options = { height, signal };
    const channels = await this.#chain.readAll(CHANNELS_PATH, encodeChannelsRequest, decodeTransferChannels, options);
    const differences = await mapWithConcurrency(channels, QUERY_CONCURRENCY, async ({ channel }) => {
      const sent = decodeSentCount(await this.#chain.read(NEXT_SEQUENCE_SEND_PATH, encodeNextSequenceSendRequest(channel), options));
      const waiting =
        sent > 0
          ? await this.#chain.readAll(PACKET_COMMITMENTS_PATH, pageKey => encodePacketCommitmentsRequest(channel, pageKey), decodeWaitingSequences, options)
          : [];
      return diffValues(
        `channel-${channel}`,
        toValues(sent, waiting),
        toValues(rows.sentByChannel.get(channel) ?? 0, rows.waitingByChannel.get(channel) ?? [])
      );
    });

    return { status: "compared", height, compared: channels.length, differences: differences.flat() };
  }

  async #readIndex(tx: ChainTransaction, foldedHeight: number) {
    const [{ firstHeight }] = await tx.select({ firstHeight: min(Blocks.height) }).from(Blocks);
    const [sync] = await tx.select().from(IndexerState).where(eq(IndexerState.stream, SYNC_STREAM));
    if (firstHeight !== FIRST_HEIGHT || !sync || sync.lastHeight - foldedHeight > MAX_BLOCKS_BEHIND_SYNC) return null;

    const sent = await tx
      .select({ channel: IbcTransfers.channel, transfers: count() })
      .from(IbcTransfers)
      .where(eq(IbcTransfers.direction, "out"))
      .groupBy(IbcTransfers.channel);
    const waiting = await tx
      .select({ channel: IbcTransfers.channel, sequence: IbcTransfers.sequence })
      .from(IbcTransfers)
      .where(and(eq(IbcTransfers.direction, "out"), isNull(IbcTransfers.outcome)));

    const waitingByChannel = new Map<number, number[]>();
    for (const { channel, sequence } of waiting) waitingByChannel.set(channel, [...(waitingByChannel.get(channel) ?? []), sequence]);

    return { sentByChannel: new Map(sent.map(({ channel, transfers }) => [channel, transfers])), waitingByChannel };
  }
}

function toValues(sent: number, waiting: number[]): CheckedValues {
  return new Map([["sent", String(sent)], ...waiting.map((sequence): [string, string] => [`transfer ${sequence}`, "waiting"])]);
}
