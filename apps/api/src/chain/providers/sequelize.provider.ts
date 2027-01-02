/* v8 ignore start */
import { chainModels } from "@akashnetwork/database/dbSchemas";
import { createOtelLogger } from "@akashnetwork/logging/otel";
import { PostgresLoggerService } from "@akashnetwork/logging/sql";
import pg from "pg";
import { Transaction as DbTransaction } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import type { InjectionToken } from "tsyringe";
import { container, instancePerContainerCachingFactory } from "tsyringe";

import { ChainConfigService } from "@src/chain/services/chain-config/chain-config.service";
import { DisposableRegistry } from "@src/core/lib/disposable-registry/disposable-registry";
import type { AppInitializer } from "@src/core/providers/app-initializer";
import { APP_INITIALIZER, ON_APP_START } from "@src/core/providers/app-initializer";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { RAW_APP_CONFIG } from "@src/core/providers/raw-app-config.provider";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";

const SEQUELIZE_LOGGER = Symbol("SEQUELIZE_LOGGER") as InjectionToken<PostgresLoggerService>;
container.register(SEQUELIZE_LOGGER, {
  useFactory: instancePerContainerCachingFactory(c => {
    return new PostgresLoggerService(c.resolve(LOGGER_FACTORY), {
      orm: "sequelize",
      useFormat: c.resolve(CoreConfigService).get("SQL_LOG_FORMAT") === "pretty"
    });
  })
});

export const CHAIN_DB = Symbol("CHAIN_DB") as InjectionToken<Sequelize>;

pg.defaults.parseInt8 = true;
const EMPTY_ARRAY = Object.freeze([]);
/** node-postgres fails the in-flight query with this when the peer closes the socket without a Postgres error. */
const CONNECTION_DROPPED_MID_QUERY = /Connection terminated unexpectedly/;
/** Only the interface answering requests is bounded, since jobs and CLI sweeps may read the chain for longer than a caller waits. */
const BOUNDED_INTERFACE = "rest";
container.register(CHAIN_DB, {
  useFactory: instancePerContainerCachingFactory(c => {
    const logger = c.resolve(SEQUELIZE_LOGGER);
    const config = c.resolve(CoreConfigService);
    const chainConfig = c.resolve(ChainConfigService);
    const dbUri = chainConfig.get("CHAIN_INDEXER_POSTGRES_DB_URI");
    const isBounded = c.resolve(RAW_APP_CONFIG).INTERFACE === BOUNDED_INTERFACE;
    const sequelize = new Sequelize(dbUri, {
      dialectModule: pg,
      dialectOptions: {
        application_name: `console-api-${config.get("NETWORK")}`,
        connectionTimeoutMillis: config.get("SEQUELIZE_CONNECTION_TIMEOUT"),
        keepAlive: config.get("SEQUELIZE_KEEP_ALIVE"),
        statement_timeout: isBounded ? chainConfig.get("BOUNDED_CHAIN_QUERY_TIMEOUT_MS") : undefined
      },
      logging: msg => logger.logQuery(msg.replace(/^Executing \(default\):/, ""), EMPTY_ARRAY as never[]),
      logQueryParameters: true,
      transactionType: DbTransaction.TYPES.IMMEDIATE,
      define: { timestamps: false, freezeTableName: true },
      models: chainModels,
      pool: {
        min: config.get("SEQUELIZE_POOL_MIN"),
        max: config.get("SEQUELIZE_POOL_MAX"),
        idle: config.get("SEQUELIZE_POOL_IDLE"),
        acquire: config.get("SEQUELIZE_POOL_ACQUIRE"),
        evict: config.get("SEQUELIZE_POOL_EVICT")
      },
      retry: {
        max: config.get("SEQUELIZE_QUERY_MAX_ATTEMPTS"),
        match: [CONNECTION_DROPPED_MID_QUERY]
      }
    });
    c.resolve(DisposableRegistry).register({ dispose: () => sequelize.close() });
    return sequelize;
  })
});

container.register(APP_INITIALIZER, {
  useFactory: instancePerContainerCachingFactory(c => {
    return {
      async [ON_APP_START]() {
        await connectUsingSequelize(c.resolve(LOGGER_FACTORY)({ context: "DB_INIT" }));
      }
    } satisfies AppInitializer;
  })
});

/**
 * Initialize database schema
 * Populate db
 * Create backups per version
 * Load from backup if exists for current version
 * @deprecated use `container.resolveAll(APP_INITIALIZER)` instead
 */
export async function connectUsingSequelize(logger = createOtelLogger({ context: "DB" })): Promise<void> {
  await authenticateDatabase(container.resolve(CHAIN_DB), logger);
}

async function authenticateDatabase(database: Sequelize, logger: ReturnType<CreateLogger>) {
  logger.debug(`Connecting to database (${database.config.host}/${database.config.database})...`);
  await database.authenticate();
  logger.debug("Connection has been established successfully.");
}
