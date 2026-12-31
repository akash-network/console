import { and, eq } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Proposals } from "@src/db/schema";
import { decodeTally, encodeTallyRequest, TALLY_PATH } from "@src/gov/gov-tally-query";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

/** Copies the chain's running tally of each proposal in voting, which it computes from every vote and delegation as it will when voting ends. */
@singleton()
export class LiveTallyJob {
  readonly #rpc: RpcClientPool;
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(@inject(RpcClientPool) rpc: RpcClientPool, @inject(CHAIN_DB) db: ChainDatabase, @inject(LoggerService) logger: LoggerService) {
    this.#rpc = rpc;
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("LIVE_TALLY");
  }

  async run(signal: AbortSignal): Promise<void> {
    const open = await this.#db.select({ id: Proposals.id }).from(Proposals).where(eq(Proposals.status, "voting_period")).orderBy(Proposals.id);
    if (open.length === 0) return;

    const height = await this.#rpc.getTipHeight();
    for (const { id } of open) {
      signal.throwIfAborted();
      const tally = decodeTally((await this.#rpc.abciQuery(TALLY_PATH, encodeTallyRequest(id), height)).value);
      if (!tally) continue;

      await this.#db
        .update(Proposals)
        .set({ liveTally: { ...tally, height, time: new Date().toISOString() } })
        .where(and(eq(Proposals.id, id), eq(Proposals.status, "voting_period")));
    }

    this.#logger.info({ event: "LIVE_TALLIES_UPDATED", height, proposals: open.length });
  }
}
