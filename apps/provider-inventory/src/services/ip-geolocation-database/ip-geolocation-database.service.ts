import type { LoggerService } from "@akashnetwork/logging";
import type { CityResponse } from "maxmind";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import { inject, singleton } from "tsyringe";

import type { EnvConfig } from "@src/providers/app-config.provider";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import { LOGGER_FACTORY } from "@src/providers/logger-factory.provider";
import type { CityReader } from "@src/services/mmdb-reader/mmdb-reader.service";
import { MmdbReaderService } from "@src/services/mmdb-reader/mmdb-reader.service";

/** Keeps a failed or not-yet-published download from being retried on every lookup of a run. */
export const MIN_DATABASE_RELOAD_INTERVAL_MS = 60 * 60 * 1000;

interface LoadedDatabase {
  edition: string;
  reader: CityReader;
}

/** DB-IP publishes its free IP to City Lite database once a month, as `dbip-city-lite-YYYY-MM.mmdb.gz`. */
@singleton()
export class IpGeolocationDatabaseService {
  readonly #mmdbReader: MmdbReaderService;
  readonly #config: EnvConfig;
  readonly #logger: LoggerService;
  #database: LoadedDatabase | null = null;
  #lastLoadStartedAt = Number.NEGATIVE_INFINITY;
  #latestLoad: Promise<void> = Promise.resolve();

  constructor(mmdbReader: MmdbReaderService, @inject(APP_CONFIG) config: EnvConfig, @inject(LOGGER_FACTORY) loggerFactory: LoggerFactory) {
    this.#mmdbReader = mmdbReader;
    this.#config = config;
    this.#logger = loggerFactory({ context: "IpGeolocationDatabase" });
  }

  async lookup(ip: string): Promise<CityResponse | null> {
    await this.#loadCurrentEdition();
    if (!this.#database) {
      throw new Error("IP geolocation database is not loaded");
    }
    return this.#database.reader.get(ip);
  }

  async #loadCurrentEdition(): Promise<void> {
    if (this.#database?.edition === toEdition(new Date())) return;
    if (Date.now() - this.#lastLoadStartedAt >= MIN_DATABASE_RELOAD_INTERVAL_MS) {
      this.#lastLoadStartedAt = Date.now();
      this.#latestLoad = this.#loadLatestEdition();
    }
    await this.#latestLoad;
  }

  async #loadLatestEdition(): Promise<void> {
    const now = new Date();
    const candidateEditions = [toEdition(now), toEdition(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1)))];

    try {
      for (const edition of candidateEditions) {
        if (this.#database?.edition === edition) return;
        const database = await this.#download(edition);
        if (database) {
          this.#database = { edition, reader: this.#mmdbReader.open(database) };
          this.#logger.info({ event: "IP_GEOLOCATION_DATABASE_LOADED", edition });
          return;
        }
      }
      throw new Error(`No DB-IP edition is published for ${candidateEditions.join(" or ")}`);
    } catch (error) {
      this.#logger.error({ event: "IP_GEOLOCATION_DATABASE_LOAD_FAILED", loadedEdition: this.#database?.edition ?? null, error });
    }
  }

  async #download(edition: string): Promise<Buffer | null> {
    const url = `${this.#config.IP_GEOLOCATION_DATABASE_BASE_URL}/dbip-city-lite-${edition}.mmdb.gz`;
    const response = await fetch(url, { signal: AbortSignal.timeout(this.#config.IP_GEOLOCATION_DATABASE_DOWNLOAD_TIMEOUT_MS) });

    if (response.status === 404) return null;
    if (!response.ok || !response.body) {
      throw new Error(`Could not download ${url}. Request failed with status code ${response.status}`);
    }

    const directory = await mkdtemp(join(tmpdir(), "dbip-city-lite-"));
    try {
      const file = join(directory, `dbip-city-lite-${edition}.mmdb`);
      await pipeline(Readable.fromWeb(response.body as ReadableStream), createGunzip(), createWriteStream(file));
      return await readFile(file);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

function toEdition(date: Date): string {
  return date.toISOString().slice(0, 7);
}
