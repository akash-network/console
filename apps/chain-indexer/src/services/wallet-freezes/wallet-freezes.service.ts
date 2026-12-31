import { and, eq, gte, lte, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { BlockEvents, EventTypes, Transactions } from "@src/db/schema";
import { decodeEventLog } from "@src/events/event-log-codec";
import { isEventLogIndexedThrough } from "@src/events/event-log-reach";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

/** The hold module emits one for each wallet it freezes: among a transaction's events when the owner or a grantee froze it, among the block's own when an upgrade did. */
const WALLET_FROZEN_EVENT_TYPE = "akash.hold.v1.EventPendingWalletAdded";

interface HeightRange {
  firstHeight: number;
  lastHeight: number;
}

interface FreezesOfTransaction {
  height: number;
  txIndex: number;
  count: number;
}

@singleton()
export class WalletFreezesService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  /** Null while the event log does not reach `lastHeight`. */
  async countFrozenByTransactions(range: HeightRange): Promise<number | null> {
    return await this.#db.transaction(
      async tx => {
        if (!(await isEventLogIndexedThrough(tx, range.lastHeight))) {
          return null;
        }

        const freezes = await findFreezesOfTransactions(tx, range);
        return freezes.length === 0 ? 0 : await countInSuccessfulTransactions(tx, freezes);
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }
}

async function findFreezesOfTransactions(tx: ChainTransaction, { firstHeight, lastHeight }: HeightRange): Promise<FreezesOfTransaction[]> {
  const [eventType] = await tx.select({ id: EventTypes.id }).from(EventTypes).where(eq(EventTypes.type, WALLET_FROZEN_EVENT_TYPE));
  if (!eventType) {
    return [];
  }

  const blocks = await tx
    .select({ height: BlockEvents.height, events: BlockEvents.events })
    .from(BlockEvents)
    .where(and(gte(BlockEvents.height, firstHeight), lte(BlockEvents.height, lastHeight), sql`${BlockEvents.typeIds} && ARRAY[${eventType.id}::integer]`));

  return blocks.flatMap(block =>
    decodeEventLog(block.events)
      .transactions.map(transaction => ({
        height: block.height,
        txIndex: transaction.index,
        count: transaction.events.filter(event => event.type === WALLET_FROZEN_EVENT_TYPE).length
      }))
      .filter(freezes => freezes.count > 0)
  );
}

async function countInSuccessfulTransactions(tx: ChainTransaction, freezes: FreezesOfTransaction[]): Promise<number> {
  const transactionKeys = sql.join(
    freezes.map(freeze => sql`(${freeze.height}::bigint, ${freeze.txIndex}::integer)`),
    sql`, `
  );
  const successful = await tx
    .select({ height: Transactions.height, index: Transactions.index })
    .from(Transactions)
    .where(and(eq(Transactions.code, 0), sql`(${Transactions.height}, ${Transactions.index}) IN (${transactionKeys})`));
  const successfulPositions = new Set(successful.map(transaction => `${transaction.height}/${transaction.index}`));

  return freezes.filter(freeze => successfulPositions.has(`${freeze.height}/${freeze.txIndex}`)).reduce((total, freeze) => total + freeze.count, 0);
}
