import { sql } from "drizzle-orm";

import { Messages, MessageTypes } from "@src/db/schema";

/** A listed message reads only the two body fields an amount can come from, so a page never loads whole message bodies. */
export const MESSAGE_LIST_COLUMNS = {
  height: Messages.height,
  txIndex: Messages.txIndex,
  index: Messages.index,
  type: MessageTypes.type,
  amount: sql<unknown>`${Messages.body} -> 'amount'`,
  deposit: sql<unknown>`${Messages.body} -> 'deposit'`
};
