import type { CityResponse } from "maxmind";
import nock from "nock";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { EnvConfig } from "@src/providers/app-config.provider";
import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import type { CityReader, MmdbReaderService } from "@src/services/mmdb-reader/mmdb-reader.service";
import { IpGeolocationDatabaseService, MIN_DATABASE_RELOAD_INTERVAL_MS } from "./ip-geolocation-database.service";

const DB_IP = "https://dbip.test";
const RECORD = mock<CityResponse>({ country: { iso_code: "CA", names: { en: "Canada" } } });

describe(IpGeolocationDatabaseService.name, () => {
  beforeAll(() => {
    nock.disableNetConnect();
  });

  afterEach(() => {
    nock.cleanAll();
    vi.useRealTimers();
  });

  afterAll(() => {
    nock.enableNetConnect();
  });

  it("downloads the current month's edition and looks the ip up in it", async () => {
    const { database, mmdbReader, reader, logger } = setup({ now: "2026-12-21T10:00:00Z" });
    const download = nock(DB_IP).get("/free/dbip-city-lite-2026-12.mmdb.gz").reply(200, gzipSync("december edition"));
    reader.get.mockReturnValue(RECORD);

    await expect(database.lookup("203.0.113.10")).resolves.toBe(RECORD);

    expect(download.isDone()).toBe(true);
    expect(mmdbReader.open).toHaveBeenCalledWith(Buffer.from("december edition"));
    expect(reader.get).toHaveBeenCalledWith("203.0.113.10");
    expect(logger.info).toHaveBeenCalledWith({ event: "IP_GEOLOCATION_DATABASE_LOADED", edition: "2026-12" });
  });

  it("returns null for an ip the database does not hold", async () => {
    const { database, reader } = setup({ now: "2026-12-21T10:00:00Z" });
    nock(DB_IP).get("/free/dbip-city-lite-2026-12.mmdb.gz").reply(200, gzipSync("december edition"));
    reader.get.mockReturnValue(null);

    await expect(database.lookup("203.0.113.10")).resolves.toBeNull();
  });

  it("falls back to the previous month's edition while the current one is not published", async () => {
    const { database, mmdbReader } = setup({ now: "2027-01-01T03:00:00Z" });
    nock(DB_IP).get("/free/dbip-city-lite-2027-01.mmdb.gz").reply(404).get("/free/dbip-city-lite-2026-12.mmdb.gz").reply(200, gzipSync("december edition"));

    await database.lookup("203.0.113.10");

    expect(mmdbReader.open).toHaveBeenCalledWith(Buffer.from("december edition"));
  });

  it("downloads the database once for every lookup of the month", async () => {
    const { database, mmdbReader, logger } = setup({ now: "2026-12-21T10:00:00Z" });
    nock(DB_IP).get("/free/dbip-city-lite-2026-12.mmdb.gz").once().reply(200, gzipSync("december edition"));

    await Promise.all([database.lookup("203.0.113.10"), database.lookup("203.0.113.11")]);
    vi.setSystemTime(new Date("2026-12-31T23:00:00Z"));
    await database.lookup("203.0.113.12");

    expect(mmdbReader.open).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("moves to the new edition once it is published, without downloading the previous one again", async () => {
    const { database, mmdbReader, logger } = setup({ now: "2027-01-01T03:00:00Z" });
    nock(DB_IP)
      .get("/free/dbip-city-lite-2027-01.mmdb.gz")
      .reply(404)
      .get("/free/dbip-city-lite-2026-12.mmdb.gz")
      .once()
      .reply(200, gzipSync("december edition"));
    await database.lookup("203.0.113.10");

    vi.setSystemTime(new Date(Date.parse("2027-01-01T03:00:00Z") + MIN_DATABASE_RELOAD_INTERVAL_MS));
    nock(DB_IP).get("/free/dbip-city-lite-2027-01.mmdb.gz").reply(404);
    await database.lookup("203.0.113.10");

    vi.setSystemTime(new Date(Date.parse("2027-01-01T03:00:00Z") + 2 * MIN_DATABASE_RELOAD_INTERVAL_MS));
    nock(DB_IP).get("/free/dbip-city-lite-2027-01.mmdb.gz").reply(200, gzipSync("january edition"));
    await database.lookup("203.0.113.10");

    expect(mmdbReader.open.mock.calls).toEqual([[Buffer.from("december edition")], [Buffer.from("january edition")]]);
    expect(nock.isDone()).toBe(true);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("does not retry a failed download before the reload interval has passed", async () => {
    const { database } = setup({ now: "2026-12-21T10:00:00Z" });
    nock(DB_IP).get("/free/dbip-city-lite-2026-12.mmdb.gz").reply(503);

    await expect(database.lookup("203.0.113.10")).rejects.toThrow(new Error("IP geolocation database is not loaded"));

    vi.setSystemTime(new Date(Date.parse("2026-12-21T10:00:00Z") + MIN_DATABASE_RELOAD_INTERVAL_MS - 1));
    await expect(database.lookup("203.0.113.10")).rejects.toThrow(new Error("IP geolocation database is not loaded"));

    vi.setSystemTime(new Date(Date.parse("2026-12-21T10:00:00Z") + MIN_DATABASE_RELOAD_INTERVAL_MS));
    const retry = nock(DB_IP).get("/free/dbip-city-lite-2026-12.mmdb.gz").reply(200, gzipSync("december edition"));
    await database.lookup("203.0.113.10");

    expect(retry.isDone()).toBe(true);
  });

  it("logs the failed status of a download", async () => {
    const { database, logger } = setup({ now: "2026-12-21T10:00:00Z" });
    nock(DB_IP).get("/free/dbip-city-lite-2026-12.mmdb.gz").reply(503);

    await database.lookup("203.0.113.10").catch(() => undefined);

    expect(logger.error).toHaveBeenCalledWith({
      event: "IP_GEOLOCATION_DATABASE_LOAD_FAILED",
      loadedEdition: null,
      error: new Error(`Could not download ${DB_IP}/free/dbip-city-lite-2026-12.mmdb.gz. Request failed with status code 503`)
    });
  });

  it("logs that no edition is published when both months are missing", async () => {
    const { database, logger } = setup({ now: "2026-12-21T10:00:00Z" });
    nock(DB_IP).get("/free/dbip-city-lite-2026-12.mmdb.gz").reply(404).get("/free/dbip-city-lite-2026-11.mmdb.gz").reply(404);

    await expect(database.lookup("203.0.113.10")).rejects.toThrow(new Error("IP geolocation database is not loaded"));

    expect(logger.error).toHaveBeenCalledWith({
      event: "IP_GEOLOCATION_DATABASE_LOAD_FAILED",
      loadedEdition: null,
      error: new Error("No DB-IP edition is published for 2026-12 or 2026-11")
    });
  });

  it("keeps serving the loaded edition when the next month's download fails", async () => {
    const { database, reader, logger } = setup({ now: "2026-12-21T10:00:00Z" });
    nock(DB_IP).get("/free/dbip-city-lite-2026-12.mmdb.gz").reply(200, gzipSync("december edition"));
    await database.lookup("203.0.113.10");

    vi.setSystemTime(new Date("2027-01-02T10:00:00Z"));
    nock(DB_IP).get("/free/dbip-city-lite-2027-01.mmdb.gz").reply(500);
    reader.get.mockReturnValue(RECORD);

    await expect(database.lookup("203.0.113.10")).resolves.toBe(RECORD);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "IP_GEOLOCATION_DATABASE_LOAD_FAILED", loadedEdition: "2026-12" }));
  });

  it("gives up on a download slower than the download timeout", async () => {
    const { database, logger } = setup({ now: "2026-12-21T10:00:00Z", downloadTimeoutMs: 20 });
    nock(DB_IP).get("/free/dbip-city-lite-2026-12.mmdb.gz").delay(200).reply(200, gzipSync("december edition"));

    await expect(database.lookup("203.0.113.10")).rejects.toThrow(new Error("IP geolocation database is not loaded"));

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ name: "TimeoutError" }) }));
  });

  it("leaves no temporary file behind", async () => {
    const { database } = setup({ now: "2026-12-21T10:00:00Z" });
    nock(DB_IP).get("/free/dbip-city-lite-2026-12.mmdb.gz").reply(200, gzipSync("december edition"));
    const countDownloadDirectories = async () => (await readdir(tmpdir())).filter(name => name.startsWith("dbip-city-lite-")).length;
    const before = await countDownloadDirectories();

    await database.lookup("203.0.113.10");

    expect(await countDownloadDirectories()).toBe(before);
  });

  function setup(input: { now: string; downloadTimeoutMs?: number }) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(input.now));
    const reader = mock<CityReader>();
    const mmdbReader = mock<MmdbReaderService>({ open: vi.fn().mockReturnValue(reader) });
    const logger = mock<ReturnType<LoggerFactory>>();
    const config = mock<EnvConfig>({
      IP_GEOLOCATION_DATABASE_BASE_URL: `${DB_IP}/free`,
      IP_GEOLOCATION_DATABASE_DOWNLOAD_TIMEOUT_MS: input.downloadTimeoutMs ?? 5_000
    });
    const database = new IpGeolocationDatabaseService(mmdbReader, config, () => logger);

    return { database, mmdbReader, reader, logger };
  }
});
