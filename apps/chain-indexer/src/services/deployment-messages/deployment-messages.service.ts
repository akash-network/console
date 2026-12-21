import type { SQL } from "drizzle-orm";
import { and, desc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, DeploymentEvents, Deployments, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { ListDeploymentMessagesResponse } from "@src/http-schemas/deployment-messages.schema";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { toHex } from "@src/services/transaction-mapping/transaction-mapping";

/** A page reads at most this many of the deployment's messages, so a history of withdrawals the page leaves out never runs in one statement. */
export const DEPLOYMENT_MESSAGES_SCAN_BUDGET = 5_000;

/** The legacy explorer hid these withdrawals and listed every later version, so the list does the same. */
export const HIDDEN_WITHDRAWAL_TYPES = ["/akash.market.v1beta1.MsgWithdrawLease", "/akash.market.v1beta2.MsgWithdrawLease"];

export interface DeploymentMessagesPage {
  limit: number;
  before?: string;
}

interface MessageKey {
  height: number;
  txIndex: number;
  index: number;
}

interface KeyRow extends Record<string, unknown> {
  height: string | number;
  tx_index: number;
  msg_index: number;
}

interface HiddenWithdrawals {
  typeIds: number[];
  minHeight: number;
  maxHeight: number;
}

interface HiddenTypeRow extends Record<string, unknown> {
  id: number;
  min_height: string | number | null;
  max_height: string | number | null;
}

/**
 * The messages that created, funded, bid on, leased, settled or closed a deployment, read from its event log, which is keyed by
 * deployment. Updates and group changes are left out with the lease closes they cause, and so is a bid that never became a lease, as
 * the legacy explorer listed them. Only the keys of a bounded slice of the history are ordered; a key is checked against the hidden
 * withdrawal types only inside the heights where those types exist, and hashes and block times are read for the page alone.
 */
@singleton()
export class DeploymentMessagesService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list(owner: string, dseq: string, { limit, before }: DeploymentMessagesPage): Promise<ListDeploymentMessagesResponse["data"] | null> {
    const [deployment] = await this.#db
      .select({ id: Deployments.id })
      .from(Deployments)
      .innerJoin(Accounts, eq(Accounts.id, Deployments.ownerAccountId))
      .where(and(eq(Accounts.address, owner), eq(Deployments.dseq, dseq)));
    if (!deployment) {
      return null;
    }

    const cursor = before === undefined ? undefined : parseCursor(before);
    const { page, nextCursor } = await this.#db.transaction(tx => scanPage(tx, deployment.id, cursor, limit), {
      isolationLevel: "repeatable read",
      accessMode: "read only"
    });
    return { messages: await this.#readMessages(page), nextCursor };
  }

  async #readMessages(keys: MessageKey[]): Promise<ListDeploymentMessagesResponse["data"]["messages"]> {
    if (keys.length === 0) {
      return [];
    }

    const triples = sql.join(
      keys.map(key => sql`(${key.height}, ${key.txIndex}, ${key.index})`),
      sql`, `
    );
    const rows = await this.#db
      .select({
        height: Messages.height,
        txIndex: Messages.txIndex,
        index: Messages.index,
        type: MessageTypes.type,
        datetime: Blocks.datetime,
        hash: Transactions.hash
      })
      .from(Messages)
      .innerJoin(MessageTypes, eq(MessageTypes.id, Messages.typeId))
      .innerJoin(Transactions, and(eq(Transactions.height, Messages.height), eq(Transactions.index, Messages.txIndex)))
      .innerJoin(Blocks, eq(Blocks.height, Messages.height))
      .where(sql`(${Messages.height}, ${Messages.txIndex}, ${Messages.index}) IN (${triples})`)
      .orderBy(desc(Messages.height), desc(Messages.txIndex), desc(Messages.index));

    return rows.map(row => ({
      height: row.height,
      datetime: row.datetime.toISOString(),
      txHash: toHex(row.hash),
      txIndex: row.txIndex,
      index: row.index,
      type: row.type
    }));
  }
}

/** Both statements share one snapshot, so a row committed between them cannot move the scan boundary the cursor resumes from. */
async function scanPage(
  tx: ChainTransaction,
  deploymentId: number,
  cursor: MessageKey | undefined,
  limit: number
): Promise<{ page: MessageKey[]; nextCursor: string | null }> {
  const hidden = await findHiddenWithdrawals(tx);
  const rows = await tx.execute<KeyRow>(sql`
    ${scannedKeys(deploymentId, cursor)}
    SELECT scanned.height, scanned.tx_index, scanned.msg_index
    FROM scanned
    WHERE ${isShown(hidden)}
    ORDER BY scanned.height DESC, scanned.tx_index DESC, scanned.msg_index DESC
    LIMIT ${limit + 1}
  `);

  const keys = rows.map(toMessageKey);
  const page = keys.slice(0, limit);
  const nextCursor = keys.length > limit ? toCursor(page[page.length - 1]) : await findScanBoundary(tx, deploymentId, cursor);
  return { page, nextCursor };
}

/**
 * The heights the hidden withdrawal types span, read off `messages_type_id_height_idx`: a message outside them cannot be of those
 * types, so only the keys inside need their message's type looked up.
 */
async function findHiddenWithdrawals(tx: ChainTransaction): Promise<HiddenWithdrawals | null> {
  const rows = await tx.execute<HiddenTypeRow>(sql`
    SELECT message_type.id,
           (SELECT min(message.height) FROM ${Messages} message WHERE message.type_id = message_type.id) AS min_height,
           (SELECT max(message.height) FROM ${Messages} message WHERE message.type_id = message_type.id) AS max_height
    FROM ${MessageTypes} message_type
    WHERE message_type.type IN (${sqlList(HIDDEN_WITHDRAWAL_TYPES)})
  `);
  const stored = rows.filter(row => row.min_height !== null && row.max_height !== null);
  if (stored.length === 0) {
    return null;
  }
  return {
    typeIds: stored.map(row => row.id),
    minHeight: Math.min(...stored.map(row => Number(row.min_height))),
    maxHeight: Math.max(...stored.map(row => Number(row.max_height)))
  };
}

/** A correlated scalar lookup by primary key, since the planner turns an `EXISTS` here into a hash of every hidden withdrawal on the chain. */
function isShown(hidden: HiddenWithdrawals | null): SQL {
  if (!hidden) {
    return sql`TRUE`;
  }
  return sql`(
    scanned.height BETWEEN ${hidden.minHeight} AND ${hidden.maxHeight}
    AND (
      SELECT message.type_id FROM ${Messages} message
      WHERE message.height = scanned.height AND message.tx_index = scanned.tx_index AND message.index = scanned.msg_index
    ) IN (${sqlList(hidden.typeIds)})
  ) IS NOT TRUE`;
}

/** The newest message keys of the deployment below the cursor, at most a scan budget of them, before the hidden withdrawals are left out. */
function scannedKeys(deploymentId: number, cursor: MessageKey | undefined): SQL {
  const belowCursor =
    cursor === undefined ? sql`TRUE` : sql`(kept.height, kept.tx_index, kept.msg_index) < (${cursor.height}, ${cursor.txIndex}, ${cursor.index})`;
  return sql`
    WITH kept AS MATERIALIZED (
      SELECT event.height, event.tx_index, event.msg_index, event.type, event.details
      FROM ${DeploymentEvents} event
      WHERE event.deployment_id = ${deploymentId}
        AND event.tx_index IS NOT NULL
        AND event.msg_index IS NOT NULL
        AND event.type NOT IN ('updated', 'group_closed', 'group_paused', 'group_started')
        AND NOT EXISTS (
          SELECT 1 FROM ${DeploymentEvents} group_event
          WHERE group_event.deployment_id = ${deploymentId}
            AND group_event.type IN ('group_closed', 'group_paused', 'group_started')
            AND group_event.height = event.height
            AND group_event.tx_index = event.tx_index
            AND group_event.msg_index = event.msg_index
        )
    ),
    leases AS (
      SELECT DISTINCT kept.details ->> 'provider' AS provider, kept.details -> 'gseq' AS gseq, kept.details -> 'oseq' AS oseq
      FROM kept
      WHERE kept.type = 'lease_created'
    ),
    scanned AS (
      SELECT DISTINCT kept.height, kept.tx_index, kept.msg_index
      FROM kept
      WHERE ${belowCursor}
        AND (
          kept.type <> 'bid_created'
          OR EXISTS (
            SELECT 1 FROM leases
            WHERE leases.provider = kept.details ->> 'provider' AND leases.gseq = kept.details -> 'gseq' AND leases.oseq = kept.details -> 'oseq'
          )
        )
      ORDER BY kept.height DESC, kept.tx_index DESC, kept.msg_index DESC
      LIMIT ${DEPLOYMENT_MESSAGES_SCAN_BUDGET}
    )
  `;
}

/** A page that came up short either reached the end of the history or used up its scan budget; the latter resumes below the last key it read. */
async function findScanBoundary(tx: ChainTransaction, deploymentId: number, cursor: MessageKey | undefined): Promise<string | null> {
  const [boundary] = await tx.execute<KeyRow>(sql`
    ${scannedKeys(deploymentId, cursor)}
    SELECT scanned.height, scanned.tx_index, scanned.msg_index
    FROM scanned
    ORDER BY scanned.height DESC, scanned.tx_index DESC, scanned.msg_index DESC
    OFFSET ${DEPLOYMENT_MESSAGES_SCAN_BUDGET - 1}
    LIMIT 1
  `);
  return boundary ? toCursor(toMessageKey(boundary)) : null;
}

function sqlList(values: Array<string | number>): SQL {
  return sql.join(
    values.map(value => sql`${value}`),
    sql`, `
  );
}

function toMessageKey(row: KeyRow): MessageKey {
  return { height: Number(row.height), txIndex: row.tx_index, index: row.msg_index };
}

function parseCursor(cursor: string): MessageKey {
  const [height, txIndex, index] = cursor.split("-").map(Number);
  return { height, txIndex, index };
}

function toCursor(key: MessageKey): string {
  return `${key.height}-${key.txIndex}-${key.index}`;
}
