import { and, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, DeploymentEvents, Deployments, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { DeploymentMessage } from "@src/http-schemas/deployment-messages.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

interface DeploymentMessageRow extends Record<string, unknown> {
  height: string | number;
  tx_index: number;
  msg_index: number;
  datetime: Date | string;
  hash: Buffer;
  type: string;
}

/**
 * The messages that created, funded, bid on, leased, settled or closed a deployment, read from its event log, which is keyed by
 * deployment. Updates and group changes are left out with the lease closes they cause, and so is a bid that never became a lease, as
 * the legacy explorer listed them.
 */
@singleton()
export class DeploymentMessagesService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list(owner: string, dseq: string): Promise<DeploymentMessage[] | null> {
    const [deployment] = await this.#db
      .select({ id: Deployments.id })
      .from(Deployments)
      .innerJoin(Accounts, eq(Accounts.id, Deployments.ownerAccountId))
      .where(and(eq(Accounts.address, owner), eq(Deployments.dseq, dseq)));
    if (!deployment) {
      return null;
    }

    const rows = await this.#db.execute<DeploymentMessageRow>(sql`
      WITH events AS (
        SELECT ${DeploymentEvents.height} AS height, ${DeploymentEvents.txIndex} AS tx_index, ${DeploymentEvents.msgIndex} AS msg_index,
               ${DeploymentEvents.type} AS type, ${DeploymentEvents.details} AS details
        FROM ${DeploymentEvents}
        WHERE ${DeploymentEvents.deploymentId} = ${deployment.id}
          AND ${DeploymentEvents.txIndex} IS NOT NULL
          AND ${DeploymentEvents.msgIndex} IS NOT NULL
          AND ${DeploymentEvents.type} NOT IN ('updated', 'group_closed', 'group_paused', 'group_started')
          AND NOT EXISTS (
            SELECT 1 FROM ${DeploymentEvents} group_event
            WHERE group_event.deployment_id = ${deployment.id}
              AND group_event.type IN ('group_closed', 'group_paused', 'group_started')
              AND group_event.height = ${DeploymentEvents.height}
              AND group_event.tx_index = ${DeploymentEvents.txIndex}
              AND group_event.msg_index = ${DeploymentEvents.msgIndex}
          )
      ),
      related AS (
        SELECT DISTINCT event.height, event.tx_index, event.msg_index
        FROM events event
        WHERE event.type <> 'bid_created'
          OR EXISTS (
            SELECT 1 FROM events lease
            WHERE lease.type = 'lease_created'
              AND lease.details ->> 'provider' = event.details ->> 'provider'
              AND lease.details -> 'gseq' = event.details -> 'gseq'
              AND lease.details -> 'oseq' = event.details -> 'oseq'
          )
      )
      SELECT related.height, related.tx_index, related.msg_index, ${Blocks.datetime} AS datetime, ${Transactions.hash} AS hash, ${MessageTypes.type} AS type
      FROM related
      INNER JOIN ${Messages} ON ${Messages.height} = related.height AND ${Messages.txIndex} = related.tx_index AND ${Messages.index} = related.msg_index
      INNER JOIN ${MessageTypes} ON ${MessageTypes.id} = ${Messages.typeId}
      INNER JOIN ${Transactions} ON ${Transactions.height} = related.height AND ${Transactions.index} = related.tx_index
      INNER JOIN ${Blocks} ON ${Blocks.height} = related.height
      WHERE ${MessageTypes.type} NOT IN ('/akash.market.v1beta1.MsgWithdrawLease', '/akash.market.v1beta2.MsgWithdrawLease')
      ORDER BY related.height DESC, related.tx_index DESC, related.msg_index DESC
    `);

    return rows.map(row => ({
      height: Number(row.height),
      datetime: new Date(row.datetime).toISOString(),
      txHash: toHex(row.hash),
      txIndex: row.tx_index,
      index: row.msg_index,
      type: row.type
    }));
  }
}
