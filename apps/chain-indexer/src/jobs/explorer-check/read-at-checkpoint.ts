import { eq } from "drizzle-orm";

import { IndexerState } from "@src/db/schema";
import type { CheckOutcome } from "@src/jobs/explorer-check/explorer-check";
import { readModulesUnderReplay } from "@src/pipeline/module-replay/replay-markers";
import type { ReplayableModule } from "@src/pipeline/modules";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";

type AtCheckpoint<T> = { status: "read"; height: number; rows: T } | Extract<CheckOutcome, { status: "skipped" }>;

/** A writer moves its checkpoint in the transaction that writes its rows, so both are read from one snapshot and the chain can be asked about that very height. */
export async function readAtCheckpoint<T>(
  db: ChainDatabase,
  { stream, module }: { stream: string; module?: ReplayableModule },
  read: (tx: ChainTransaction, height: number) => Promise<T>
): Promise<AtCheckpoint<T>> {
  return db.transaction(
    async tx => {
      const [checkpoint] = await tx.select().from(IndexerState).where(eq(IndexerState.stream, stream));
      if (!checkpoint) return { status: "skipped", reason: "no-checkpoint" };
      if (module && (await readModulesUnderReplay(tx)).includes(module)) return { status: "skipped", reason: "under-replay" };

      return { status: "read", height: checkpoint.lastHeight, rows: await read(tx, checkpoint.lastHeight) };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}
