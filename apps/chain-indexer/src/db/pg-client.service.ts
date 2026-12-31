import postgres from "postgres";
import { inject, singleton } from "tsyringe";

import type { EnvConfig } from "@src/config/env.config";
import { cancelOnRequestAbort } from "@src/db/request-query-cancellation";
import { APP_CONFIG } from "@src/providers/app-config.provider";

@singleton()
export class PgClientService {
  readonly client: postgres.Sql;

  constructor(@inject(APP_CONFIG) config: EnvConfig) {
    this.client = cancelOnRequestAbort(postgres(config.POSTGRES_DB_URI, { max: 10, connection: sessionParameters(config) }));
  }

  async dispose(): Promise<void> {
    await this.client.end({ timeout: 5 });
  }
}

/** Backfill and module replay re-derive anything a database crash loses from their checkpoint, which commits in the same transaction, so they skip waiting for the WAL flush; sync never does. */
const BACKFILL_SESSION_PARAMETERS: Partial<postgres.ConnectionParameters> = { synchronous_commit: "off" };

/** The api role's sessions are read-only and time-bounded at the server, whatever credentials it was handed; a writer's are bounded too, so a lock wait or a stuck statement fails and is retried instead of hanging. */
function sessionParameters(config: EnvConfig): Partial<postgres.ConnectionParameters> {
  if (config.INDEXER_ROLE !== "api") {
    return {
      statement_timeout: config.WRITER_STATEMENT_TIMEOUT_MS,
      lock_timeout: config.WRITER_LOCK_TIMEOUT_MS,
      idle_in_transaction_session_timeout: config.WRITER_IDLE_IN_TRANSACTION_TIMEOUT_MS,
      ...(config.INDEXER_ROLE === "backfill" ? BACKFILL_SESSION_PARAMETERS : {})
    };
  }
  return { default_transaction_read_only: true, statement_timeout: config.API_STATEMENT_TIMEOUT_MS };
}
