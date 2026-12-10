import { and, asc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { BlockEvents, Blocks, EventTypes, IndexerState, Messages, MessageTypes, Transactions } from "@src/db/schema";
import { decodeEventLog } from "@src/events/event-log-codec";
import type { GrantChange } from "@src/http-schemas/grant-changes.schema";
import { replayStream } from "@src/pipeline/modules";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { Registry } from "@src/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import type { GrantChangeInBlock, GrantFilter } from "@src/services/grant-changes/grant-changes-in-event-log";
import { findGrantChangesInEventLog, GRANT_EVENT_TYPES } from "@src/services/grant-changes/grant-changes-in-event-log";
import { toProtoJson } from "@src/services/transaction-mapping/message-proto-json";

export interface GrantChangesFilter extends GrantFilter {
  afterHeight: number;
  before: { height: number; txIndex: number };
}

type PositionedChange = GrantChangeInBlock & { height: number };

/** While a replay rebuilds the event log, live sync leaves it to the replay, so it reaches only as far as the replay has got. */
const EVENTS_REPLAY_STREAM = replayStream("events");

/** Reads how a grant changed out of the event log: the messages that made authz save or delete it, with the granter's coins each one moved. */
@singleton()
export class GrantChangesService {
  readonly #db: ChainDatabase;
  readonly #registry: Registry;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(TYPE_REGISTRY) registry: Registry) {
    this.#db = db;
    this.#registry = registry;
  }

  /** Oldest first, from the block after `afterHeight` up to the transaction at `before`; null while the event log does not reach that transaction's block. */
  async list(filter: GrantChangesFilter): Promise<GrantChange[] | null> {
    return await this.#db.transaction(
      async tx => {
        if (!(await isEventLogIndexedThrough(tx, filter.before.height))) {
          return null;
        }

        const changes = await findChanges(tx, filter);
        return changes.length === 0 ? [] : await this.#withMessages(tx, changes);
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  /** A failed transaction saves no grant, and a message that is not stored cannot be replayed, so both are left out. */
  async #withMessages(tx: ChainTransaction, changes: PositionedChange[]): Promise<GrantChange[]> {
    const transactionKeys = sql.join(
      changes.map(change => sql`(${change.height}::bigint, ${change.txIndex}::integer)`),
      sql`, `
    );
    const messages = await tx
      .select({ height: Messages.height, txIndex: Messages.txIndex, index: Messages.index, type: MessageTypes.type, body: Messages.body })
      .from(Messages)
      .innerJoin(MessageTypes, eq(MessageTypes.id, Messages.typeId))
      .innerJoin(Transactions, and(eq(Transactions.height, Messages.height), eq(Transactions.index, Messages.txIndex), eq(Transactions.code, 0)))
      .where(sql`(${Messages.height}, ${Messages.txIndex}) IN (${transactionKeys})`);
    const messageByPosition = new Map(messages.map(message => [positionKey(message.height, message.txIndex, message.index), message]));

    return changes.flatMap(change => {
      const message = messageByPosition.get(positionKey(change.height, change.txIndex, change.msgIndex));
      return message ? [{ ...change, type: message.type, data: toProtoJson(this.#registry, message.type, message.body) }] : [];
    });
  }
}

async function isEventLogIndexedThrough(tx: ChainTransaction, height: number): Promise<boolean> {
  const [block] = await tx.select({ height: Blocks.height }).from(Blocks).where(eq(Blocks.height, height));
  const [replay] = await tx.select({ lastHeight: IndexerState.lastHeight }).from(IndexerState).where(eq(IndexerState.stream, EVENTS_REPLAY_STREAM));

  return block !== undefined && (replay === undefined || replay.lastHeight >= height);
}

async function findChanges(tx: ChainTransaction, { afterHeight, before, ...grant }: GrantChangesFilter): Promise<PositionedChange[]> {
  const eventTypes = await tx.select({ id: EventTypes.id }).from(EventTypes).where(inArray(EventTypes.type, GRANT_EVENT_TYPES));
  if (eventTypes.length === 0) {
    return [];
  }

  const grantEventTypeIds = sql.join(
    eventTypes.map(eventType => sql`${eventType.id}::integer`),
    sql`, `
  );
  const blocks = await tx
    .select({ height: BlockEvents.height, events: BlockEvents.events })
    .from(BlockEvents)
    .where(and(gt(BlockEvents.height, afterHeight), lte(BlockEvents.height, before.height), sql`${BlockEvents.typeIds} && ARRAY[${grantEventTypeIds}]`))
    .orderBy(asc(BlockEvents.height));

  return blocks
    .flatMap(block => findGrantChangesInEventLog(decodeEventLog(block.events), grant).map(change => ({ ...change, height: block.height })))
    .filter(change => change.height < before.height || change.txIndex < before.txIndex);
}

function positionKey(height: number, txIndex: number, msgIndex: number): string {
  return `${height}/${txIndex}/${msgIndex}`;
}
