import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, DailyPrices, DeploymentEvents, Deployments, IndexerState, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { DeploymentDeposit, DeploymentDepositsTip, ListDeploymentDepositsResponse } from "@src/http-schemas/deployment-deposits.schema";
import { replayStream } from "@src/pipeline/modules";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

export interface DeploymentDepositsFilter {
  owners: string[];
  dseq?: string;
  from: Date;
  to: Date;
  limit: number;
  after?: string;
}

interface DeploymentDepositRow extends Record<string, unknown> {
  deployment_id: string | number;
  ordinal: number;
  owner: string;
  dseq: string;
  kind: DeploymentDeposit["kind"];
  height: string | number;
  datetime: Date | string;
  hash: Buffer | null;
  denom: string;
  amount: string;
  micro_usd: number;
}

/** A deposit sent through an authz exec is not a top-up of its own here: the legacy accounting saw only direct deposit messages, and left the rest in the create's share. */
const DEPOSIT_MESSAGE_TYPES = [
  "/akash.deployment.v1beta1.MsgDepositDeployment",
  "/akash.deployment.v1beta2.MsgDepositDeployment",
  "/akash.deployment.v1beta3.MsgDepositDeployment",
  "/akash.escrow.v1.MsgAccountDeposit"
];

/**
 * What a set of owners put into their deployments in a window of block time, read from each deployment's event log: every top-up, and
 * for a deployment created in the window what it holds beyond its top-ups.
 */
@singleton()
export class DeploymentDepositsService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list({ owners, dseq, from, to, limit, after }: DeploymentDepositsFilter): Promise<ListDeploymentDepositsResponse["data"]> {
    const depositTypes = sql.join(
      DEPOSIT_MESSAGE_TYPES.map(type => sql`${type}`),
      sql`, `
    );
    const ownerAddresses = sql.join(
      owners.map(owner => sql`${owner}`),
      sql`, `
    );
    const onlyThatDeployment = dseq === undefined ? sql`` : sql`AND ${Deployments.dseq} = ${dseq}`;
    const onlyAfterCursor = after === undefined ? sql`` : sql`AND (deposits.height, deposits.ordinal, owned.id) > (${sql.join(toCursorKey(after), sql`, `)})`;

    const rows = await this.#db.execute<DeploymentDepositRow>(sql`
      WITH owned AS (
        SELECT ${Deployments.id} AS id, ${Accounts.address} AS owner, ${Deployments.dseq} AS dseq, ${Deployments.denom} AS denom, ${Deployments.deposit} AS deposit
        FROM ${Deployments}
        INNER JOIN ${Accounts} ON ${Accounts.id} = ${Deployments.ownerAccountId}
        WHERE ${Accounts.address} IN (${ownerAddresses}) ${onlyThatDeployment}
      ),
      top_ups AS (
        SELECT owned.id, ${DeploymentEvents.height} AS height, ${DeploymentEvents.ordinal} AS ordinal, ${DeploymentEvents.txIndex} AS tx_index,
               (${DeploymentEvents.details} ->> 'amount')::numeric AS amount
        FROM owned
        INNER JOIN ${DeploymentEvents} ON ${DeploymentEvents.deploymentId} = owned.id AND ${DeploymentEvents.type} = 'deposited'
        INNER JOIN ${Messages}
          ON ${Messages.height} = ${DeploymentEvents.height} AND ${Messages.txIndex} = ${DeploymentEvents.txIndex} AND ${Messages.index} = ${DeploymentEvents.msgIndex}
        INNER JOIN ${MessageTypes} ON ${MessageTypes.id} = ${Messages.typeId} AND ${MessageTypes.type} IN (${depositTypes})
      ),
      deposits AS (
        SELECT owned.id, 'top_up' AS kind, top_ups.height, top_ups.ordinal, top_ups.tx_index, top_ups.amount
        FROM owned
        INNER JOIN top_ups ON top_ups.id = owned.id
        UNION ALL
        SELECT owned.id, 'deployment_create', ${DeploymentEvents.height}, ${DeploymentEvents.ordinal}, ${DeploymentEvents.txIndex},
               trunc(owned.deposit) - COALESCE((SELECT sum(top_ups.amount) FROM top_ups WHERE top_ups.id = owned.id), 0)
        FROM owned
        INNER JOIN ${DeploymentEvents} ON ${DeploymentEvents.deploymentId} = owned.id AND ${DeploymentEvents.type} = 'created'
      )
      SELECT owned.id AS deployment_id, deposits.ordinal, owned.owner, owned.dseq::text AS dseq, deposits.kind, deposits.height, ${Blocks.datetime} AS datetime, ${Transactions.hash} AS hash, owned.denom,
             deposits.amount::text AS amount,
             (GREATEST(deposits.amount, 0) * CASE
               WHEN owned.denom = 'uakt' THEN COALESCE(${DailyPrices.price}::double precision, 0)
               WHEN owned.denom IN ('uusdc', 'uact') THEN 1
               ELSE 0
             END)::double precision AS micro_usd
      FROM deposits
      INNER JOIN owned ON owned.id = deposits.id
      INNER JOIN ${Blocks} ON ${Blocks.height} = deposits.height
      LEFT JOIN ${Transactions} ON ${Transactions.height} = deposits.height AND ${Transactions.index} = deposits.tx_index
      LEFT JOIN ${DailyPrices} ON ${DailyPrices.date} = (${Blocks.datetime} AT TIME ZONE 'UTC')::date AND ${DailyPrices.denom} = 'uakt'
      WHERE ${Blocks.datetime} >= ${from.toISOString()}::timestamptz AND ${Blocks.datetime} < ${to.toISOString()}::timestamptz ${onlyAfterCursor}
      ORDER BY deposits.height, deposits.ordinal, owned.id
      LIMIT ${limit + 1}
    `);
    const page = rows.slice(0, limit);

    return { deposits: page.map(toDeposit), nextCursor: rows.length > limit ? toCursor(page[page.length - 1]) : null };
  }

  /** The newest block whose deposits `list` can see, which tells a caller whether a deposit it did not find is missing or only not indexed yet. */
  async findTip(): Promise<DeploymentDepositsTip | null> {
    const [row] = await this.#db.execute<{ height: string | number; datetime: Date | string }>(sql`
      SELECT ${Blocks.height} AS height, ${Blocks.datetime} AS datetime
      FROM ${Blocks}
      WHERE ${Blocks.height} <= COALESCE(
        (SELECT ${IndexerState.lastHeight} FROM ${IndexerState} WHERE ${IndexerState.stream} = ${DEPLOYMENT_EVENTS_REPLAY_STREAM}),
        9223372036854775807
      )
      ORDER BY ${Blocks.height} DESC
      LIMIT 1
    `);

    return row ? { height: Number(row.height), datetime: new Date(row.datetime).toISOString() } : null;
  }
}

/** While a replay rebuilds the deployment events, live sync leaves them to it, so they reach only as far as the replay has got. */
const DEPLOYMENT_EVENTS_REPLAY_STREAM = replayStream("akash");

/** A deployment's events are numbered within their block, so block, number and deployment name one deposit and order a deployment's deposits as they happened. */
function toCursor(row: DeploymentDepositRow): string {
  return `${row.height}-${row.ordinal}-${row.deployment_id}`;
}

function toCursorKey(cursor: string) {
  const [height, ordinal, deploymentId] = cursor.split("-");
  return [sql`${height}::bigint`, sql`${ordinal}::integer`, sql`${deploymentId}::bigint`];
}

function toDeposit(row: DeploymentDepositRow): DeploymentDeposit {
  return {
    owner: row.owner,
    dseq: row.dseq,
    kind: row.kind,
    height: Number(row.height),
    datetime: new Date(row.datetime).toISOString(),
    txHash: row.hash ? toHex(row.hash) : null,
    denom: row.denom,
    amount: row.amount,
    microUsd: Number(row.micro_usd)
  };
}
