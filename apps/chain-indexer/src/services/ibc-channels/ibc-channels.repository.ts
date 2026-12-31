import { asc, isNull, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, IbcChannels, IbcTransfers } from "@src/db/schema";
import type { IbcTransferDirection } from "@src/ibc/ibc-transfer-events";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { firstHeightAtOrAfter } from "@src/services/block-time/first-height-at-or-after";

export type IbcChannelRow = typeof IbcChannels.$inferSelect;

/** Transfers of one token in one direction of a channel, from the start of a window until now. */
export interface IbcTraffic {
  windowIndex: number;
  channel: number;
  direction: IbcTransferDirection;
  denom: string;
  transfers: number;
  failed: number;
  received: number;
  receivedAmount: string;
}

export interface LastIbcTransfer {
  channel: number;
  direction: IbcTransferDirection;
  time: Date;
}

/** The transfer channels as the `ibc-channels` job last read them, and what the stored transfers say of each. */
@singleton()
export class IbcChannelsRepository {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async save(channels: Array<Omit<IbcChannelRow, "checkedAt">>, checkedAt = new Date()): Promise<void> {
    if (channels.length === 0) return;

    await this.#db.transaction(async tx => {
      await tx.delete(IbcChannels);
      await tx.insert(IbcChannels).values(channels.map(channel => ({ ...channel, checkedAt })));
    });
  }

  async list(): Promise<IbcChannelRow[]> {
    return this.#db.select().from(IbcChannels).orderBy(asc(IbcChannels.channel));
  }

  /** Every transfer since each of the given times. The heights are read first, so that the planner knows how few rows the windows hold. */
  async listTraffic(since: Date[]): Promise<IbcTraffic[]> {
    const heights = await this.#db.execute<{ height: string }>(
      sql.join(
        since.map(time => sql`SELECT ${firstHeightAtOrAfter(time)} AS height`),
        sql` UNION ALL `
      )
    );
    const startHeights = heights.map(({ height }) => height);
    const earliestHeight = startHeights.map(BigInt).reduce((earliest, height) => (height < earliest ? height : earliest));

    const rows = await this.#db.execute<{
      window_index: number;
      channel: number;
      direction: IbcTransferDirection;
      denom: string;
      transfers: number;
      failed: number;
      received: number;
      received_amount: string;
    }>(sql`
      SELECT
        since.window_index,
        ${IbcTransfers.channel} AS channel,
        ${IbcTransfers.direction} AS direction,
        ${IbcTransfers.denom} AS denom,
        count(*)::integer AS transfers,
        (count(*) FILTER (WHERE ${IbcTransfers.outcome} IN ('refused', 'timed_out')))::integer AS failed,
        (count(*) FILTER (WHERE ${IbcTransfers.outcome} = 'received'))::integer AS received,
        COALESCE(sum(${IbcTransfers.amount}) FILTER (WHERE ${IbcTransfers.outcome} = 'received'), 0)::text AS received_amount
      FROM ${IbcTransfers}
      JOIN (
        SELECT (position - 1)::integer AS window_index, height
        FROM unnest(${sql.param(startHeights)}::bigint[]) WITH ORDINALITY AS starts(height, position)
      ) since ON ${IbcTransfers.height} >= since.height
      WHERE ${IbcTransfers.height} >= ${String(earliestHeight)}::bigint
      GROUP BY 1, 2, 3, 4
    `);

    return rows.map(({ window_index: windowIndex, received_amount: receivedAmount, ...row }) => ({ ...row, windowIndex, receivedAmount }));
  }

  async listLastTransfers(): Promise<LastIbcTransfer[]> {
    const rows = await this.#db.execute<{ channel: number; direction: IbcTransferDirection; time: string }>(sql`
      SELECT ${IbcChannels.channel} AS channel, directions.direction, ${Blocks.datetime} AS time
      FROM ${IbcChannels}
      CROSS JOIN (VALUES ('in'), ('out')) AS directions(direction)
      JOIN LATERAL (
        SELECT ${IbcTransfers.height} AS height
        FROM ${IbcTransfers}
        WHERE ${IbcTransfers.channel} = ${IbcChannels.channel} AND ${IbcTransfers.direction} = directions.direction::cosmos.ibc_transfer_direction
        ORDER BY ${IbcTransfers.height} DESC
        LIMIT 1
      ) last ON true
      JOIN ${Blocks} ON ${Blocks.height} = last.height
    `);

    return rows.map(({ time, ...row }) => ({ ...row, time: new Date(time) }));
  }

  /** How many departures of each channel have no outcome yet. */
  async countWaiting(): Promise<Map<number, number>> {
    const rows = await this.#db
      .select({ channel: IbcTransfers.channel, count: sql<number>`count(*)::integer` })
      .from(IbcTransfers)
      .where(isNull(IbcTransfers.outcome))
      .groupBy(IbcTransfers.channel);

    return new Map(rows.map(({ channel, count }) => [channel, count]));
  }
}
