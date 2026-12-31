import { sql } from "drizzle-orm";

import { DeploymentEvents, MAX_INDEXED_MEMO_LENGTH, Messages, MessageTypes, Transactions } from "@src/db/schema";

/** The `indexer_state` stream holding the height up to which `lease_memo_deployments` is complete. */
export const LEASE_MEMO_DEPLOYMENTS_STREAM = "lease-memo-deployments";

const CREATE_LEASE_MESSAGE_TYPES = ["/akash.market.v1beta4.MsgCreateLease", "/akash.market.v1beta5.MsgCreateLease"];

/** A lease created through an authz `MsgExec` or derived from an event names another message, so it is not counted. */
export const memoLeaseEventsJoin = sql`
  FROM ${DeploymentEvents}
  INNER JOIN ${Transactions} ON ${Transactions.height} = ${DeploymentEvents.height} AND ${Transactions.index} = ${DeploymentEvents.txIndex}
  INNER JOIN ${Messages}
    ON ${Messages.height} = ${DeploymentEvents.height} AND ${Messages.txIndex} = ${DeploymentEvents.txIndex} AND ${Messages.index} = ${DeploymentEvents.msgIndex}
  INNER JOIN ${MessageTypes} ON ${MessageTypes.id} = ${Messages.typeId} AND ${MessageTypes.type} IN (${sql.join(
    CREATE_LEASE_MESSAGE_TYPES.map(type => sql`${type}`),
    sql`, `
  )})
`;

/** Spelled as the memo index's own predicate, without which the planner cannot use that index; the route asks for no longer memo. */
export const isWithinTheMemoIndex = sql`length(${Transactions.memo}) <= ${sql.raw(String(MAX_INDEXED_MEMO_LENGTH))}`;
