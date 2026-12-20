import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BlockArchiveService } from "@src/archive/block-archive.service";
import { envSchema } from "@src/config/env.config";
import type { ArchiveCompactionJob } from "@src/jobs/archive-compaction/archive-compaction.job";
import type { EscrowCheckJob } from "@src/jobs/escrow-check/escrow-check.job";
import type { JobRunRecorder } from "@src/jobs/job-run-recorder.service";
import { JobsRunnerService } from "@src/jobs/jobs-runner.service";
import type { KeybaseIdentitiesJob } from "@src/jobs/keybase-identities/keybase-identities.job";
import type { NetworkInfoJob } from "@src/jobs/network-info/network-info.job";
import type { PriceHistoryJob } from "@src/jobs/price-history/price-history.job";
import type { LoggerService } from "@src/providers/logging.provider";

describe(JobsRunnerService.name, () => {
  it("runs the price, keybase, escrow check and network info jobs at start and stops them on dispose", async () => {
    const { runner, priceHistory, keybase, escrowCheck, networkInfo, recorder } = setup({ coinId: "akash-network" });

    const started = runner.start();
    await vi.waitFor(() => expect(recorder.onSuccess).toHaveBeenCalledTimes(4));
    await runner.dispose();
    await started;

    expect(priceHistory.run).toHaveBeenCalledTimes(1);
    expect(keybase.run).toHaveBeenCalledTimes(1);
    expect(escrowCheck.run).toHaveBeenCalledTimes(1);
    expect(networkInfo.run).toHaveBeenCalledTimes(1);
    expect(recorder.onStart).toHaveBeenCalledWith("price-history");
    expect(recorder.onStart).toHaveBeenCalledWith("keybase-identities");
    expect(recorder.onStart).toHaveBeenCalledWith("escrow-check");
    expect(recorder.onStart).toHaveBeenCalledWith("network-info");
  });

  it("snapshots the network info again after its own interval", async () => {
    vi.useFakeTimers();
    const { runner, networkInfo } = setup({ coinId: "", networkInfoIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(networkInfo.run).toHaveBeenCalledTimes(2);
  });

  it("checks the escrow again after its own interval", async () => {
    vi.useFakeTimers();
    const { runner, escrowCheck } = setup({ coinId: "", escrowCheckIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(escrowCheck.run).toHaveBeenCalledTimes(2);
  });

  it("leaves the price job out when no coin id is configured", async () => {
    const { runner, priceHistory, keybase, logger } = setup({ coinId: "" });

    const started = runner.start();
    await vi.waitFor(() => expect(keybase.run).toHaveBeenCalledTimes(1));
    await runner.dispose();
    await started;

    expect(priceHistory.run).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "JOBS_STARTED", jobs: ["keybase-identities", "escrow-check", "network-info"] }));
  });

  it("compacts the archive at start and again after its own interval when an archive is configured", async () => {
    vi.useFakeTimers();
    const { runner, archiveCompaction, logger } = setup({ coinId: "", hasArchive: true, archiveCompactionIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(archiveCompaction.run).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: "JOBS_STARTED", jobs: ["keybase-identities", "escrow-check", "network-info", "archive-compaction"] })
    );
  });

  it("leaves the archive compaction out when no archive is configured", async () => {
    const { runner, keybase, archiveCompaction } = setup({ coinId: "" });

    const started = runner.start();
    await vi.waitFor(() => expect(keybase.run).toHaveBeenCalledTimes(1));
    await runner.dispose();
    await started;

    expect(archiveCompaction.run).not.toHaveBeenCalled();
  });

  function setup(input: {
    coinId: string;
    escrowCheckIntervalMs?: number;
    hasArchive?: boolean;
    archiveCompactionIntervalMs?: number;
    networkInfoIntervalMs?: number;
  }) {
    const config = envSchema.parse({
      POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit",
      INDEXER_ROLE: "jobs",
      PRICE_COINGECKO_ID: input.coinId,
      ESCROW_CHECK_INTERVAL_MS: input.escrowCheckIntervalMs,
      ARCHIVE_COMPACTION_INTERVAL_MS: input.archiveCompactionIntervalMs,
      NETWORK_INFO_INTERVAL_MS: input.networkInfoIntervalMs
    });
    const recorder = mock<JobRunRecorder>();
    recorder.onStart.mockResolvedValue(undefined);
    recorder.onSuccess.mockResolvedValue(undefined);
    recorder.onFailure.mockResolvedValue(undefined);
    const priceHistory = mock<PriceHistoryJob>();
    priceHistory.run.mockResolvedValue(undefined);
    const keybase = mock<KeybaseIdentitiesJob>();
    keybase.run.mockResolvedValue(undefined);
    const escrowCheck = mock<EscrowCheckJob>();
    escrowCheck.run.mockResolvedValue(undefined);
    const archiveCompaction = mock<ArchiveCompactionJob>();
    archiveCompaction.run.mockResolvedValue(undefined);
    const networkInfo = mock<NetworkInfoJob>();
    networkInfo.run.mockResolvedValue(undefined);
    const archive = mock<BlockArchiveService>();
    archive.isEnabled.mockReturnValue(input.hasArchive ?? false);
    const logger = mock<LoggerService>();

    const runner = new JobsRunnerService(recorder, priceHistory, keybase, escrowCheck, archiveCompaction, networkInfo, archive, config, logger);
    return { runner, recorder, priceHistory, keybase, escrowCheck, archiveCompaction, networkInfo, logger };
  }
});
