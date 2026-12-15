import { eq } from "drizzle-orm";

import { Blocks, IndexerState } from "@src/db/schema";
import { replayStream } from "@src/pipeline/modules";
import type { ChainTransaction } from "@src/providers/db.provider";

/** While a replay rebuilds the event log, live sync leaves it to the replay, so it reaches only as far as the replay has got. */
const EVENTS_REPLAY_STREAM = replayStream("events");

export async function isEventLogIndexedThrough(tx: ChainTransaction, height: number): Promise<boolean> {
  const [block] = await tx.select({ height: Blocks.height }).from(Blocks).where(eq(Blocks.height, height));
  const [replay] = await tx.select({ lastHeight: IndexerState.lastHeight }).from(IndexerState).where(eq(IndexerState.stream, EVENTS_REPLAY_STREAM));

  return block !== undefined && (replay === undefined || replay.lastHeight >= height);
}
