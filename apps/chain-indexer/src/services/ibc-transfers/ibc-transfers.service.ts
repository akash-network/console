import type { SQL } from "drizzle-orm";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, IbcTransfers, NetworkRollups, Transactions } from "@src/db/schema";
import type { IbcRelayer, IbcTransferHistory, IbcTransferPage, ListIbcTransfersQuery } from "@src/http-schemas/ibc-transfers.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { firstHeightAtOrAfter } from "@src/services/block-time/first-height-at-or-after";
import { toDayPoints } from "@src/services/ibc-transfers/day-points";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

const MILLISECONDS_PER_DAY = 86_400_000;

type TransferKey = Pick<typeof IbcTransfers.$inferSelect, "height" | "txIndex" | "direction" | "channel" | "sequence">;

/** The token transfers with other chains as the `ibc-transfers` job folded them: one by one, per day and per relayer. */
@singleton()
export class IbcTransfersService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list({ channel, direction, outcome, limit, before }: ListIbcTransfersQuery): Promise<IbcTransferPage> {
    const page = this.#db
      .select()
      .from(IbcTransfers)
      .where(
        and(
          onChannel(channel),
          direction && eq(IbcTransfers.direction, direction),
          outcome && withOutcome(outcome),
          before === undefined ? undefined : sql`(${KEY_COLUMNS}) < ${toKeyValues(before)}`
        )
      )
      .orderBy(...LATEST_FIRST)
      .limit(limit + 1)
      .as("page");
    const settled = this.#db.select({ height: Blocks.height, datetime: Blocks.datetime }).from(Blocks).as("settled");

    const rows = await this.#db
      .select({
        direction: page.direction,
        channel: page.channel,
        sequence: page.sequence,
        height: page.height,
        txIndex: page.txIndex,
        denom: page.denom,
        amount: page.amount,
        sender: page.sender,
        receiver: page.receiver,
        outcome: page.outcome,
        relayer: page.relayer,
        datetime: Blocks.datetime,
        txHash: Transactions.hash,
        settledAt: settled.datetime
      })
      .from(page)
      .innerJoin(Blocks, eq(Blocks.height, page.height))
      .innerJoin(Transactions, and(eq(Transactions.height, page.height), eq(Transactions.index, page.txIndex)))
      .leftJoin(settled, eq(settled.height, page.settledHeight))
      .orderBy(desc(page.height), desc(page.txIndex), desc(page.direction), desc(page.channel), desc(page.sequence));

    const shown = rows.slice(0, limit);
    return {
      data: shown.map(({ txIndex: _, datetime, txHash, settledAt, ...transfer }) => ({
        ...transfer,
        datetime: datetime.toISOString(),
        txHash: toHex(txHash),
        settledAt: settledAt?.toISOString() ?? null
      })),
      nextCursor: rows.length > limit ? toCursor(shown[shown.length - 1]) : null
    };
  }

  async listDays({ channel, days }: { channel?: number; days: number }): Promise<IbcTransferHistory> {
    const closedDays = await this.#db
      .select({ day: NetworkRollups.date, closeHeight: NetworkRollups.closeHeight })
      .from(NetworkRollups)
      .orderBy(asc(NetworkRollups.date));
    const points = toDayPoints(closedDays, days);
    if (points.length === 0) return { startsOn: null, points: [] };

    const rows = await this.#db.execute<{ position: number; arrivals: number; departures: number; failed: number }>(sql`
      SELECT
        width_bucket(${IbcTransfers.height}, ${sql.param(points.map(({ fromHeight }) => fromHeight))}::bigint[]) AS position,
        (count(*) FILTER (WHERE ${IbcTransfers.direction} = 'in'))::integer AS arrivals,
        (count(*) FILTER (WHERE ${IbcTransfers.direction} = 'out'))::integer AS departures,
        (count(*) FILTER (WHERE ${FAILED}))::integer AS failed
      FROM ${IbcTransfers}
      WHERE ${and(
        sql`${IbcTransfers.height} >= ${points[0].fromHeight}::bigint`,
        sql`${IbcTransfers.height} <= ${closedDays[closedDays.length - 1].closeHeight}::bigint`,
        onChannel(channel)
      )}
      GROUP BY 1
    `);
    const countsByPosition = new Map(rows.map(({ position, ...counts }) => [position, counts]));

    return {
      startsOn: closedDays[0].day,
      points: points.map(({ day, dayCount }, index) => ({
        day,
        dayCount,
        ...(countsByPosition.get(index + 1) ?? { arrivals: 0, departures: 0, failed: 0 })
      }))
    };
  }

  /** The height is read first, so that the planner knows how few rows the period holds. */
  async listRelayers({ channel, days, limit }: { channel?: number; days: number; limit: number }, now = new Date()): Promise<IbcRelayer[]> {
    const [{ height }] = await this.#db.execute<{ height: string }>(
      sql`SELECT ${firstHeightAtOrAfter(new Date(now.getTime() - days * MILLISECONDS_PER_DAY))} AS height`
    );
    const rows = await this.#db.execute<{ address: string; arrivals: number; departures: number; channels: number[]; last_active_at: string }>(sql`
      SELECT relayers.address, relayers.arrivals, relayers.departures, relayers.channels, ${Blocks.datetime} AS last_active_at
      FROM (
        SELECT
          ${IbcTransfers.relayer} AS address,
          (count(*) FILTER (WHERE ${IbcTransfers.direction} = 'in'))::integer AS arrivals,
          (count(*) FILTER (WHERE ${IbcTransfers.direction} = 'out'))::integer AS departures,
          array_agg(DISTINCT ${IbcTransfers.channel} ORDER BY ${IbcTransfers.channel}) AS channels,
          max(${IbcTransfers.settledHeight}) AS last_height
        FROM ${IbcTransfers}
        WHERE ${and(sql`${IbcTransfers.height} >= ${height}::bigint`, sql`${IbcTransfers.relayer} IS NOT NULL`, onChannel(channel))}
        GROUP BY 1
        ORDER BY count(*) DESC, 1
        LIMIT ${limit}
      ) relayers
      JOIN ${Blocks} ON ${Blocks.height} = relayers.last_height
      ORDER BY relayers.arrivals + relayers.departures DESC, relayers.address
    `);

    return rows.map(({ last_active_at: lastActiveAt, ...relayer }) => ({ ...relayer, lastActiveAt: new Date(lastActiveAt).toISOString() }));
  }
}

const KEY_COLUMNS = sql`${IbcTransfers.height}, ${IbcTransfers.txIndex}, ${IbcTransfers.direction}, ${IbcTransfers.channel}, ${IbcTransfers.sequence}`;
const LATEST_FIRST = [
  desc(IbcTransfers.height),
  desc(IbcTransfers.txIndex),
  desc(IbcTransfers.direction),
  desc(IbcTransfers.channel),
  desc(IbcTransfers.sequence)
];
/** Written out as the partial index has it, which a parameter would keep the planner from using. */
const FAILED = sql`${IbcTransfers.outcome} IN ('refused', 'timed_out')`;

function onChannel(channel: number | undefined): SQL | undefined {
  return channel === undefined ? undefined : eq(IbcTransfers.channel, channel);
}

function withOutcome(outcome: NonNullable<ListIbcTransfersQuery["outcome"]>): SQL | undefined {
  if (outcome === "waiting") return sql`${IbcTransfers.outcome} IS NULL`;
  return outcome === "received" ? eq(IbcTransfers.outcome, outcome) : and(FAILED, eq(IbcTransfers.outcome, outcome));
}

function toCursor({ height, txIndex, direction, channel, sequence }: TransferKey): string {
  return [height, txIndex, direction, channel, sequence].join("-");
}

function toKeyValues(cursor: string): SQL {
  const [height, txIndex, direction, channel, sequence] = cursor.split("-");
  return sql`(${height}::bigint, ${txIndex}::integer, ${direction}::cosmos.ibc_transfer_direction, ${channel}::integer, ${sequence}::bigint)`;
}
