import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { ChainContinuityError } from "@src/pipeline/chain-continuity-error";
import { ERROR_LOG_AFTER_FAILURES, retryTransient } from "@src/pipeline/transient-retry";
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

  function setup(input: { stopped?: boolean } = {}) {
    const logger = mock<LoggerService>();
    const run = async (operation: () => Promise<string>) => {
      vi.useFakeTimers();
      try {
        const result = retryTransient(operation, { isStopped: () => input.stopped ?? false, logger, logContext: { event: "SYNC_BLOCK_RETRY", height: 7 } });
        result.catch(() => undefined);
        await vi.runAllTimersAsync();
        return await result;
      } finally {
        vi.useRealTimers();
      }
    };
    return { run, logger };
  }
});
