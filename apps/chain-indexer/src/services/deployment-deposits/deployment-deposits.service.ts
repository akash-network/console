import type { SQL } from "drizzle-orm";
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
 * for a deployment created in the window its first deposit with any later deposit that was not a top-up.
 */
@singleton()
export class DeploymentDepositsService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  /** The window is narrowed to block heights before anything is joined, so a page costs what happened in the window rather than the owners' whole history. */
  /** Only the deployments open at some point of the window are probed for events, so an owner's closed history costs nothing. */
  async list({ owners, dseq, from, to, limit, after }: DeploymentDepositsFilter): Promise<ListDeploymentDepositsResponse["data"]> {
    const ownerAddresses = sql.join(
      owners.map(owner => sql`${owner}`),
      sql`, `
    );
    const onlyThatDeployment = dseq === undefined ? sql`` : sql`AND ${Deployments.dseq} = ${dseq}`;
    const onlyAfterCursor =
      after === undefined ? sql`` : sql`WHERE (deposits.height, deposits.ordinal, deposits.id) > (${sql.join(toCursorKey(after), sql`, `)})`;

    const rows = await this.#db.execute<DeploymentDepositRow>(sql`
      WITH owned AS (
        SELECT ${Deployments.id} AS id, ${Accounts.address} AS owner, ${Deployments.dseq} AS dseq
        FROM ${Deployments}
        INNER JOIN ${Accounts} ON ${Accounts.id} = ${Deployments.ownerAccountId}
        WHERE ${Accounts.address} IN (${ownerAddresses}) ${onlyThatDeployment}
          AND ${Deployments.createdHeight} < ${firstHeightAtOrAfter(to)}
          AND (${Deployments.closedHeight} IS NULL OR ${Deployments.closedHeight} >= ${firstHeightAtOrAfter(from)})
      ),
      funding AS (
        SELECT owned.id, owned.owner, owned.dseq, funded.type, funded.height, funded.ordinal, funded.tx_index, funded.msg_index, funded.details
        FROM owned
        INNER JOIN ${DeploymentEvents} funded ON funded.deployment_id = owned.id AND funded.type IN ('created', 'deposited')
        WHERE funded.height >= ${firstHeightAtOrAfter(from)} AND funded.height < ${firstHeightAtOrAfter(to)}
      ),
      deposits AS (
        SELECT funding.id, funding.owner, funding.dseq, funding.details ->> 'denom' AS denom, 'top_up' AS kind, funding.height, funding.ordinal, funding.tx_index,
               (funding.details ->> 'amount')::numeric AS amount
        FROM funding
        WHERE funding.type = 'deposited' AND ${isSentByDepositMessage(sql`funding`)}
        UNION ALL
        SELECT funding.id, funding.owner, funding.dseq, funding.details ->> 'denom', 'deployment_create', funding.height, funding.ordinal, funding.tx_index,
               (funding.details ->> 'deposit')::numeric + COALESCE((
                 SELECT sum((deposited.details ->> 'amount')::numeric)
                 FROM ${DeploymentEvents} deposited
                 WHERE deposited.deployment_id = funding.id AND deposited.type = 'deposited' AND NOT ${isSentByDepositMessage(sql`deposited`)}
               ), 0)
        FROM funding
        WHERE funding.type = 'created'
      )
      SELECT deposits.id AS deployment_id, deposits.ordinal, deposits.owner, deposits.dseq::text AS dseq, deposits.kind, deposits.height, ${Blocks.datetime} AS datetime, ${Transactions.hash} AS hash, deposits.denom,
             deposits.amount::text AS amount,
             (deposits.amount * CASE
               WHEN deposits.denom = 'uakt' THEN COALESCE(${DailyPrices.price}::double precision, 0)
               WHEN deposits.denom IN ('uusdc', 'uact') THEN 1
               ELSE 0
             END)::double precision AS micro_usd
      FROM deposits
      INNER JOIN ${Blocks} ON ${Blocks.height} = deposits.height
      LEFT JOIN ${Transactions} ON ${Transactions.height} = deposits.height AND ${Transactions.index} = deposits.tx_index
      LEFT JOIN ${DailyPrices} ON ${DailyPrices.date} = (${Blocks.datetime} AT TIME ZONE 'UTC')::date AND ${DailyPrices.denom} = 'uakt'
      ${onlyAfterCursor}
      ORDER BY deposits.height, deposits.ordinal, deposits.id
      LIMIT ${limit + 1}
    `);
    const page = rows.slice(0, limit);

    return { deposits: page.map(toDeposit), nextCursor: rows.length > limit ? toCursor(page[page.length - 1]) : null };
  }

  /** The newest block whose deposits `list` can see, which tells a caller whether a deposit it did not find is missing or only not indexed yet; a replay that has committed nothing yet answers with the first block, so its rebuild is still reported. */
  async findTip(): Promise<DeploymentDepositsTip | null> {
    const [row] = await this.#db.execute<{ height: string | number; datetime: Date | string; rebuilding: boolean }>(sql`
      SELECT
        ${Blocks.height} AS height,
        ${Blocks.datetime} AS datetime,
        EXISTS (SELECT 1 FROM ${IndexerState} WHERE ${IndexerState.stream} = ${DEPLOYMENT_EVENTS_REPLAY_STREAM}) AS rebuilding
      FROM ${Blocks}
      WHERE ${Blocks.height} <= COALESCE(
        (
          SELECT GREATEST(${IndexerState.lastHeight}, (SELECT MIN(first_block.height) FROM ${Blocks} AS first_block))
          FROM ${IndexerState}
          WHERE ${IndexerState.stream} = ${DEPLOYMENT_EVENTS_REPLAY_STREAM}
        ),
        9223372036854775807
      )
      ORDER BY ${Blocks.height} DESC
      LIMIT 1
    `);

    return row ? { height: Number(row.height), datetime: new Date(row.datetime).toISOString(), rebuilding: row.rebuilding } : null;
  }
}

const NO_SUCH_HEIGHT = sql`9223372036854775807`;

/** Block times only grow with height, so a window of block time is a range of heights. */
function firstHeightAtOrAfter(time: Date): SQL {
  return sql`COALESCE((
    SELECT ${Blocks.height} FROM ${Blocks} WHERE ${Blocks.datetime} >= ${time.toISOString()}::timestamptz ORDER BY ${Blocks.datetime} LIMIT 1
  ), ${NO_SUCH_HEIGHT})`;
}

function isSentByDepositMessage(event: SQL): SQL {
  const depositTypes = sql.join(
    DEPOSIT_MESSAGE_TYPES.map(type => sql`${type}`),
    sql`, `
  );
  return sql`EXISTS (
    SELECT 1
    FROM ${Messages}
    INNER JOIN ${MessageTypes} ON ${MessageTypes.id} = ${Messages.typeId}
    WHERE ${Messages.height} = ${event}.height AND ${Messages.txIndex} = ${event}.tx_index AND ${Messages.index} = ${event}.msg_index
      AND ${MessageTypes.type} IN (${depositTypes})
  )`;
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
