import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";

/** Same statement as the backfill in migration 0038, so it heals rows a writer that predates the column left behind, in either direction. */
const RECONCILE_LEASES_CLOSED_HEIGHT = sql`
  UPDATE akash.deployments d
  SET leases_closed_height = derived.leases_closed_height
  FROM (
    SELECT open.id,
           (SELECT max(l.closed_height) FROM akash.leases l WHERE l.deployment_id = open.id HAVING bool_and(l.closed_height IS NOT NULL)) AS leases_closed_height
    FROM akash.deployments open
    WHERE open.closed_height IS NULL
  ) derived
  WHERE d.id = derived.id AND d.leases_closed_height IS DISTINCT FROM derived.leases_closed_height
`;

/** Recomputes `leases_closed_height` on the open deployments whose stored value disagrees with their leases. */
@singleton()
export class LeasesClosedHeightReconciler {
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("LEASES_CLOSED_HEIGHT");
  }

  async reconcile(): Promise<number> {
    const result = await this.#db.execute(RECONCILE_LEASES_CLOSED_HEIGHT);
    const repaired = result.count;
    if (repaired > 0) {
      this.#logger.warn({ event: "LEASES_CLOSED_HEIGHT_REPAIRED", deployments: repaired });
    }
    return repaired;
  }
}
