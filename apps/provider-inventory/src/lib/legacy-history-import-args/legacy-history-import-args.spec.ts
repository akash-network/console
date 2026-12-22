import { describe, expect, it } from "vitest";

import { DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE, parseLegacyHistoryImportArgs, toDay } from "./legacy-history-import-args";

const NOW = new Date("2026-03-10T00:30:00.000Z");

describe(parseLegacyHistoryImportArgs.name, () => {
  it("imports everything up to yesterday in default batches when given no option", () => {
    expect(parseLegacyHistoryImportArgs([], NOW)).toEqual({ from: undefined, to: "2026-03-09", dryRun: false, batchSize: DEFAULT_BATCH_SIZE });
  });

  it("takes the days, the dry run flag and the batch size from the options", () => {
    const args = parseLegacyHistoryImportArgs(["--from", "2024-01-31", "--to=2024-02-29", "--dry-run", "--batch-size", "50"], NOW);

    expect(args).toEqual({ from: "2024-01-31", to: "2024-02-29", dryRun: true, batchSize: 50 });
  });

  it("accepts a single day", () => {
    expect(parseLegacyHistoryImportArgs(["--from", "2026-03-09", "--to", "2026-03-09"], NOW)).toMatchObject({ from: "2026-03-09", to: "2026-03-09" });
  });

  it("accepts yesterday as the last day", () => {
    expect(parseLegacyHistoryImportArgs(["--to", "2026-03-09"], NOW).to).toBe("2026-03-09");
  });

  it("refuses today, which the daily stats recorder owns", () => {
    expect(() => parseLegacyHistoryImportArgs(["--to", "2026-03-10"], NOW)).toThrow(
      "--to must be 2026-03-09 or earlier: today belongs to the daily stats recorder"
    );
  });

  it("refuses a first day after the last day", () => {
    expect(() => parseLegacyHistoryImportArgs(["--from", "2026-03-02", "--to", "2026-03-01"], NOW)).toThrow("--from 2026-03-02 is after --to 2026-03-01");
  });

  it("refuses a first day after the default last day", () => {
    expect(() => parseLegacyHistoryImportArgs(["--from", "2026-03-10"], NOW)).toThrow("--from 2026-03-10 is after --to 2026-03-09");
  });

  it.each(["2026-3-01", "2026-03-01T00:00:00Z", " 2026-03-01", "2026-03-01 ", "yesterday", "2026-02-30", "2026-13-01", "2026-00-10"])(
    "refuses %j as a day",
    value => {
      expect(() => parseLegacyHistoryImportArgs(["--from", value], NOW)).toThrow(`--from must be a UTC day as YYYY-MM-DD, got "${value}"`);
      expect(() => parseLegacyHistoryImportArgs(["--to", value], NOW)).toThrow(`--to must be a UTC day as YYYY-MM-DD, got "${value}"`);
    }
  );

  it("accepts the largest batch size", () => {
    expect(parseLegacyHistoryImportArgs(["--batch-size", String(MAX_BATCH_SIZE)], NOW).batchSize).toBe(MAX_BATCH_SIZE);
  });

  it("accepts a batch size of one", () => {
    expect(parseLegacyHistoryImportArgs(["--batch-size", "1"], NOW).batchSize).toBe(1);
  });

  it.each(["0", "-1", "1.5", "abc", "", String(MAX_BATCH_SIZE + 1)])("refuses %j as a batch size", value => {
    expect(() => parseLegacyHistoryImportArgs([`--batch-size=${value}`], NOW)).toThrow(
      `--batch-size must be an integer from 1 to ${MAX_BATCH_SIZE}, got "${value}"`
    );
  });

  it("refuses an unknown option", () => {
    expect(() => parseLegacyHistoryImportArgs(["--force"], NOW)).toThrow(/Unknown option '--force'/);
  });

  it("refuses a positional argument", () => {
    expect(() => parseLegacyHistoryImportArgs(["2026-03-01"], NOW)).toThrow(/Unexpected argument '2026-03-01'/);
  });
});

describe(toDay.name, () => {
  it("returns the utc day of a date", () => {
    expect(toDay(new Date("2026-03-01T23:59:59.999-05:00"))).toBe("2026-03-02");
  });
});
