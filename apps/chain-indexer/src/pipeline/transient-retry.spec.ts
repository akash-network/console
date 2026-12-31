import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { ChainContinuityError } from "@src/pipeline/chain-continuity-error";
import type { IndexRestoreWait } from "@src/pipeline/transient-retry";
import { ERROR_LOG_AFTER_FAILURES, INDEX_RESTORE_WAIT_LOG_INTERVAL_MS, retryTransient } from "@src/pipeline/transient-retry";
import type { LoggerService } from "@src/providers/logging.provider";

describe(retryTransient.name, () => {
  it("logs the first failures in a row as warnings and the later ones as errors", async () => {
    const { run, logger } = setup();
    const failure = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
    const operation = vi.fn<() => Promise<string>>();
    operation
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockResolvedValue("committed");

    const result = await run(operation);

    expect(result).toBe("committed");
    expect(ERROR_LOG_AFTER_FAILURES).toBe(3);
    expect(logger.warn.mock.calls).toEqual([
      [{ event: "SYNC_BLOCK_RETRY", height: 7, attempt: 1, delayMs: 1_000, error: failure }],
      [{ event: "SYNC_BLOCK_RETRY", height: 7, attempt: 2, delayMs: 2_000, error: failure }]
    ]);
    expect(logger.error.mock.calls).toEqual([
      [{ event: "SYNC_BLOCK_RETRY", height: 7, attempt: 3, delayMs: 4_000, error: failure }],
      [{ event: "SYNC_BLOCK_RETRY", height: 7, attempt: 4, delayMs: 8_000, error: failure }]
    ]);
  });

  it("gives up after ten attempts with the last error", async () => {
    const { run } = setup();
    const operation = vi.fn<() => Promise<string>>().mockRejectedValue(new Error("statement timeout"));

    await expect(run(operation)).rejects.toThrow("statement timeout");
    expect(operation).toHaveBeenCalledTimes(10);
  });

  it("caps the backoff at thirty seconds", async () => {
    const { run, logger } = setup();
    const operation = vi.fn<() => Promise<string>>().mockRejectedValue(new Error("statement timeout"));

    await expect(run(operation)).rejects.toThrow();
    expect(logger.error.mock.calls.map(([entry]) => (entry as { delayMs: number }).delayMs)).toEqual([4_000, 8_000, 16_000, 30_000, 30_000, 30_000, 30_000]);
  });

  it("rethrows a continuity break without retrying", async () => {
    const { run } = setup();
    const operation = vi.fn<() => Promise<string>>().mockRejectedValue(new ChainContinuityError("fork"));

    await expect(run(operation)).rejects.toThrow("fork");
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it("rethrows without retrying once the runner is stopping", async () => {
    const { run } = setup({ stopped: true });
    const operation = vi.fn<() => Promise<string>>().mockRejectedValue(new Error("connection terminated"));

    await expect(run(operation)).rejects.toThrow("connection terminated");
    expect(operation).toHaveBeenCalledTimes(1);
  });

  describe("when a lock wait times out behind a deferred-index restore", () => {
    it("waits the restore out without spending the retry budget and logs the wait once a minute", async () => {
      const { run, logger, indexRestore } = setup({ restoreRunning: true });
      const operation = failingTimes(150, lockTimeout());

      const result = await run(operation);

      expect(result).toBe("committed");
      expect(operation).toHaveBeenCalledTimes(151);
      expect(indexRestore.onWait).toHaveBeenCalledTimes(150);
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn.mock.calls).toEqual([
        [{ event: "WRITER_WAITING_FOR_INDEX_RESTORE", retryEvent: "SYNC_BLOCK_RETRY", height: 7 }],
        [{ event: "WRITER_WAITING_FOR_INDEX_RESTORE", retryEvent: "SYNC_BLOCK_RETRY", height: 7 }],
        [{ event: "WRITER_WAITING_FOR_INDEX_RESTORE", retryEvent: "SYNC_BLOCK_RETRY", height: 7 }]
      ]);
      expect(INDEX_RESTORE_WAIT_LOG_INTERVAL_MS).toBe(60_000);
    });

    it("recognises the lock timeout on the driver error itself as well as on a wrapped cause", async () => {
      const { run, logger } = setup({ restoreRunning: true });
      const operation = failingTimes(1, Object.assign(new Error("lock timeout"), { code: "55P03" }));

      await expect(run(operation)).resolves.toBe("committed");
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "WRITER_WAITING_FOR_INDEX_RESTORE" }));
    });

    it("spends the retry budget on a lock timeout when no restore is running", async () => {
      const { run, logger, indexRestore } = setup({ restoreRunning: false });
      const operation = failingTimes(1, lockTimeout());

      await run(operation);

      expect(indexRestore.onWait).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "SYNC_BLOCK_RETRY", attempt: 1 }));
    });

    it("spends the retry budget when the restore check itself fails", async () => {
      const { run, logger, indexRestore } = setup({ restoreRunning: true });
      indexRestore.isRunning.mockRejectedValue(new Error("database unreachable"));

      await run(failingTimes(1, lockTimeout()));

      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "SYNC_BLOCK_RETRY", attempt: 1 }));
    });

    it("spends the retry budget on any other error while a restore is running", async () => {
      const { run, logger, indexRestore } = setup({ restoreRunning: true });

      await run(failingTimes(1, Object.assign(new Error("statement timeout"), { cause: { code: "57014" } })));

      expect(indexRestore.isRunning).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "SYNC_BLOCK_RETRY", attempt: 1 }));
    });

    it("stops waiting once the runner is stopping", async () => {
      const { run, indexRestore } = setup({ restoreRunning: true, stopped: true });

      await expect(run(failingTimes(1, lockTimeout()))).rejects.toThrow("canceling statement due to lock timeout");
      expect(indexRestore.isRunning).not.toHaveBeenCalled();
    });
  });

  function lockTimeout() {
    return Object.assign(new Error("canceling statement due to lock timeout"), { cause: { code: "55P03" } });
  }

  function failingTimes(times: number, error: Error) {
    const operation = vi.fn<() => Promise<string>>();
    for (let failure = 0; failure < times; failure++) {
      operation.mockRejectedValueOnce(error);
    }
    return operation.mockResolvedValue("committed");
  }

  function setup(input: { stopped?: boolean; restoreRunning?: boolean } = {}) {
    const logger = mock<LoggerService>();
    const indexRestore = mock<IndexRestoreWait>();
    indexRestore.isRunning.mockResolvedValue(input.restoreRunning ?? false);
    const run = async (operation: () => Promise<string>) => {
      vi.useFakeTimers();
      try {
        const result = retryTransient(operation, {
          isStopped: () => input.stopped ?? false,
          logger,
          logContext: { event: "SYNC_BLOCK_RETRY", height: 7 },
          ...(input.restoreRunning === undefined ? {} : { indexRestore })
        });
        result.catch(() => undefined);
        await vi.runAllTimersAsync();
        return await result;
      } finally {
        vi.useRealTimers();
      }
    };
    return { run, logger, indexRestore };
  }
});
