import postgres from "postgres";
import type { InjectionToken } from "tsyringe";
import { container, instancePerContainerCachingFactory } from "tsyringe";
import { z } from "zod";

import { DB_LOGGER } from "@src/providers/postgres.provider";
import { RAW_APP_CONFIG } from "@src/providers/raw-app-config.provider";

export type LegacyDatabase = postgres.Sql<{ bigint: bigint }>;
export const LEGACY_PG_CLIENT = Symbol("LEGACY_PG_CLIENT") as InjectionToken<LegacyDatabase>;

const legacyEnvSchema = z.object({
  LEGACY_POSTGRES_DB_URI: z.string().min(1)
});

container.register(LEGACY_PG_CLIENT, {
  useFactory: instancePerContainerCachingFactory(c => {
    const { LEGACY_POSTGRES_DB_URI } = legacyEnvSchema.parse(c.resolve(RAW_APP_CONFIG));
    const logger = c.resolve(DB_LOGGER);
    return postgres(LEGACY_POSTGRES_DB_URI, {
      infer: true,
      max: 1,
      /** Every transaction on this connection is read-only, so the import can never write to the legacy database. */
      connection: {
        application_name: "provider-inventory-legacy-history-import",
        default_transaction_read_only: true,
        TimeZone: "UTC"
      },
      onnotice: msg => logger.logNotice(msg),
      types: { bigint: postgres.BigInt }
    });
  })
});
