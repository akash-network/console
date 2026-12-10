import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { ListMessagesResponse } from "@src/http-schemas/messages.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { Registry } from "@src/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import { toProtoJson } from "@src/services/transaction-mapping/message-proto-json";

export interface MessagesOfTypeFilter {
  type: string;
  fromHeight: number;
  toHeight: number;
  limit: number;
  after?: string;
}

/** Lists the messages of one type that succeeded in a range of blocks, in chain order, for readers that replay a kind of message. */
@singleton()
export class MessageQueryService {
  readonly #db: ChainDatabase;
  readonly #registry: Registry;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(TYPE_REGISTRY) registry: Registry) {
    this.#db = db;
    this.#registry = registry;
  }

  async listByType({ type, fromHeight, toHeight, limit, after }: MessagesOfTypeFilter): Promise<ListMessagesResponse["data"]> {
    const [messageType] = await this.#db.select({ id: MessageTypes.id }).from(MessageTypes).where(eq(MessageTypes.type, type));
    if (!messageType) {
      return { messages: [], nextCursor: null };
    }

    const rows = await this.#db
      .select({ height: Messages.height, datetime: Blocks.datetime, txIndex: Messages.txIndex, index: Messages.index, body: Messages.body })
      .from(Messages)
      .innerJoin(Transactions, and(eq(Transactions.height, Messages.height), eq(Transactions.index, Messages.txIndex), eq(Transactions.code, 0)))
      .innerJoin(Blocks, eq(Blocks.height, Messages.height))
      .where(
        and(
          eq(Messages.typeId, messageType.id),
          gte(Messages.height, fromHeight),
          lte(Messages.height, toHeight),
          after === undefined ? undefined : sql`(${Messages.height}, ${Messages.txIndex}, ${Messages.index}) > (${sql.join(toCursorKey(after), sql`, `)})`
        )
      )
      .orderBy(asc(Messages.height), asc(Messages.txIndex), asc(Messages.index))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      messages: page.map(row => ({
        height: row.height,
        datetime: row.datetime.toISOString(),
        txIndex: row.txIndex,
        index: row.index,
        type,
        data: toProtoJson(this.#registry, type, row.body)
      })),
      nextCursor: rows.length > limit ? `${last.height}-${last.txIndex}-${last.index}` : null
    };
  }
}

function toCursorKey(cursor: string) {
  const [height, txIndex, index] = cursor.split("-");
  return [sql`${height}::bigint`, sql`${txIndex}::integer`, sql`${index}::integer`];
}
