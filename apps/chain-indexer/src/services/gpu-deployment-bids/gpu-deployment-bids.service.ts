import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import {
  Accounts,
  Blocks,
  DeploymentEvents,
  DeploymentGroupResources,
  DeploymentGroups,
  Deployments,
  Messages,
  MessageTypes,
  Transactions
} from "@src/db/schema";
import { setTransactionStatementTimeout } from "@src/db/statement-timeout";
import type { GpuDeployment, ListGpuDeploymentBidsResponse } from "@src/http-schemas/gpu-deployment-bids.schema";
import type { EnvConfig } from "@src/providers/app-config.provider";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { Registry } from "@src/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import { toProtoJson } from "@src/services/transaction-mapping/message-proto-json";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

export interface GpuDeploymentBidsFilter {
  minHeight: number;
  limit: number;
  after?: string;
}

interface DeploymentRow extends Record<string, unknown> {
  id: string | number;
  owner: string;
  dseq: string;
  created_height: string | number;
}

interface BidRow extends Record<string, unknown> {
  deployment_id: string | number;
  height: string | number;
  datetime: Date | string;
  hash: Buffer;
  type: string;
  body: unknown;
}

const BID_MESSAGE_TYPES = ["/akash.market.v1beta4.MsgCreateBid", "/akash.market.v1beta5.MsgCreateBid"];

/** Deployments that ask for exactly one gpu in some resource, with every bid placed on them: what a gpu's market price is read from. */
@singleton()
export class GpuDeploymentBidsService {
  readonly #db: ChainDatabase;
  readonly #registry: Registry;
  readonly #config: EnvConfig;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(TYPE_REGISTRY) registry: Registry, @inject(APP_CONFIG) config: EnvConfig) {
    this.#db = db;
    this.#registry = registry;
    this.#config = config;
  }

  /** Both reads share one snapshot, so a page never lists a deployment without the bids already placed on it. */
  async list({ minHeight, limit, after }: GpuDeploymentBidsFilter): Promise<ListGpuDeploymentBidsResponse["data"]> {
    return await this.#db.transaction(
      async tx => {
        await setTransactionStatementTimeout(tx, this.#config.API_SLOW_STATEMENT_TIMEOUT_MS);
        const rows = await findDeployments(tx, { minHeight, limit: limit + 1, after });
        const page = rows.slice(0, limit);
        const bids = page.length === 0 ? [] : await findBids(tx, page, minHeight);
        const last = page[page.length - 1];

        return {
          deployments: page.map(deployment => this.#toDeployment(deployment, bids)),
          nextCursor: rows.length > limit ? `${last.created_height}-${last.id}` : null
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  #toDeployment(deployment: DeploymentRow, bids: BidRow[]): GpuDeployment {
    return {
      owner: deployment.owner,
      dseq: deployment.dseq,
      createdHeight: Number(deployment.created_height),
      bids: bids
        .filter(bid => String(bid.deployment_id) === String(deployment.id))
        .map(bid => ({
          height: Number(bid.height),
          datetime: new Date(bid.datetime).toISOString(),
          txHash: toHex(bid.hash),
          type: bid.type,
          data: toProtoJson(this.#registry, bid.type, bid.body)
        }))
    };
  }
}

async function findDeployments(tx: ChainTransaction, { minHeight, limit, after }: GpuDeploymentBidsFilter): Promise<DeploymentRow[]> {
  const onlyAfterCursor = after === undefined ? sql`` : sql`AND (${Deployments.createdHeight}, ${Deployments.id}) > (${sql.join(toCursorKey(after), sql`, `)})`;

  return await tx.execute<DeploymentRow>(sql`
    SELECT ${Deployments.id} AS id, ${Accounts.address} AS owner, ${Deployments.dseq}::text AS dseq, ${Deployments.createdHeight} AS created_height
    FROM ${Deployments}
    INNER JOIN ${Accounts} ON ${Accounts.id} = ${Deployments.ownerAccountId}
    WHERE ${Deployments.createdHeight} >= ${minHeight} ${onlyAfterCursor}
      AND EXISTS (
        SELECT 1
        FROM ${DeploymentGroups}
        INNER JOIN ${DeploymentGroupResources} ON ${DeploymentGroupResources.deploymentGroupId} = ${DeploymentGroups.id}
        WHERE ${DeploymentGroups.deploymentId} = ${Deployments.id} AND ${DeploymentGroupResources.gpuUnits} = 1
      )
    ORDER BY ${Deployments.createdHeight}, ${Deployments.id}
    LIMIT ${limit}
  `);
}

async function findBids(tx: ChainTransaction, deployments: DeploymentRow[], minHeight: number): Promise<BidRow[]> {
  const deploymentIds = sql.join(
    deployments.map(deployment => sql`${deployment.id}::bigint`),
    sql`, `
  );
  const bidTypes = sql.join(
    BID_MESSAGE_TYPES.map(type => sql`${type}`),
    sql`, `
  );

  return await tx.execute<BidRow>(sql`
    SELECT ${DeploymentEvents.deploymentId} AS deployment_id, ${Messages.height} AS height, ${Blocks.datetime} AS datetime, ${Transactions.hash} AS hash,
           ${MessageTypes.type} AS type, ${Messages.body} AS body
    FROM ${DeploymentEvents}
    INNER JOIN ${Messages}
      ON ${Messages.height} = ${DeploymentEvents.height} AND ${Messages.txIndex} = ${DeploymentEvents.txIndex} AND ${Messages.index} = ${DeploymentEvents.msgIndex}
    INNER JOIN ${MessageTypes} ON ${MessageTypes.id} = ${Messages.typeId} AND ${MessageTypes.type} IN (${bidTypes})
    INNER JOIN ${Transactions} ON ${Transactions.height} = ${Messages.height} AND ${Transactions.index} = ${Messages.txIndex}
    INNER JOIN ${Blocks} ON ${Blocks.height} = ${Messages.height}
    WHERE ${DeploymentEvents.deploymentId} IN (${deploymentIds})
      AND ${DeploymentEvents.type} = 'bid_created'
      AND ${DeploymentEvents.height} >= ${minHeight}
    ORDER BY ${Messages.height}, ${Messages.txIndex}, ${Messages.index}
  `);
}

function toCursorKey(cursor: string) {
  const [createdHeight, id] = cursor.split("-");
  return [sql`${createdHeight}::bigint`, sql`${id}::bigint`];
}
