import "@src/providers/legacy-postgres.provider";

import { container } from "tsyringe";

import { parseLegacyHistoryImportArgs } from "@src/lib/legacy-history-import-args/legacy-history-import-args";
import { LEGACY_PG_CLIENT } from "@src/providers/legacy-postgres.provider";
import { LOGGER_FACTORY } from "@src/providers/logger-factory.provider";
import { PG_CLIENT } from "@src/providers/postgres.provider";
import { LegacyHistoryImporterService } from "@src/services/legacy-history-importer/legacy-history-importer.service";

export async function run(argv: string[]): Promise<void> {
  const logger = container.resolve(LOGGER_FACTORY)({ context: "LegacyHistoryImport" });

  try {
    await container.resolve(LegacyHistoryImporterService).import(parseLegacyHistoryImportArgs(argv, new Date()));
  } catch (error) {
    logger.error({ event: "LEGACY_HISTORY_IMPORT_FAILED", error });
    process.exitCode = 1;
  } finally {
    await Promise.allSettled([PG_CLIENT, LEGACY_PG_CLIENT].map(async token => await container.resolve(token).end({ timeout: 5 })));
  }
}
